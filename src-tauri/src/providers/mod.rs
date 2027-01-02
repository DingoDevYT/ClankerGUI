pub mod claude_cli;
mod claude_cloud;
mod claude_extensions;
pub mod claude_past;
#[cfg(test)]
pub mod fake;
mod planned;

use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::Arc,
};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio_util::sync::CancellationToken;

use crate::{allowance::Share, setup::ChatSetup, store::Settings};

/// What a provider calls the tools the app itself has for a chat.
pub const OWN_TOOLS: &str = "clankergui";

pub type EventSink = Arc<dyn Fn(ProviderEvent) + Send + Sync>;

/// Reports a turn the host did not start, with the chat's id and what was sent, if anything.
/// None if the chat is unknown or already working. The provider ends the turn by sending
/// `Done` or `Failed` into the sink, once it is ready for the chat's next turn.
pub type OutsideTurns = Arc<dyn Fn(&str, Option<String>) -> Option<(EventSink, TurnControl)> + Send + Sync>;

/// Picks up a turn that was under way when the app closed: its reply is built again from the
/// start. None if the chat no longer has it.
pub type ResumeTurns = Arc<dyn Fn(&str, &Turn) -> Option<(EventSink, TurnControl)> + Send + Sync>;

/// Reports where the provider's own apps can reach a chat, or None once they no longer can.
pub type RemoteLinks = Arc<dyn Fn(&str, Option<String>) + Send + Sync>;

/// Reports what goes on in a chat beside its replies, each time that changes.
pub type BackgroundSink = Arc<dyn Fn(&str, Background) + Send + Sync>;

/// Answers what a chat says to the app's own tools, in the Model Context Protocol.
pub type OwnTools = Arc<dyn Fn(&str, &Value) -> Value + Send + Sync>;

/// How a provider tells the host about what it did not ask for.
pub struct Outside {
    pub turn: OutsideTurns,
    pub resume: ResumeTurns,
    pub link: RemoteLinks,
    pub background: BackgroundSink,
    pub tools: OwnTools,
}

/// What goes on in a chat whether or not a reply is being written.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Background {
    pub jobs: Vec<BackgroundJob>,
    pub schedules: Vec<Schedule>,
    /// Nothing runs for this chat now. Its schedules start again with its next message.
    pub asleep: bool,
    /// The account the jobs run on, whichever is in use by now.
    pub account: String,
}

impl Background {
    pub fn is_empty(&self) -> bool {
        self.jobs.is_empty() && self.schedules.is_empty()
    }
}

/// A command or a sub-agent that goes on by itself.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundJob {
    /// Empty when the provider has not said it, and then it cannot be stopped by itself.
    pub id: String,
    /// What the provider calls this kind of job, such as "local_bash" or "local_agent".
    pub kind: String,
    pub description: String,
    /// Milliseconds since 1970.
    pub started_at: i64,
}

/// Something the model is told to do at a set time.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Schedule {
    pub id: String,
    /// Minute, hour, day, month and weekday, as cron writes them.
    pub cron: String,
    /// The same in words, if the provider has them.
    pub text: String,
    pub prompt: String,
    pub recurring: bool,
    /// The next time as the provider last said it, in milliseconds since 1970.
    pub next_at: Option<i64>,
}

/// A schedule for one time is forgotten this long after it, in case nobody said that it ran.
const PAST: i64 = 60_000;

impl Schedule {
    pub fn is_over(&self, now: i64) -> bool {
        !self.recurring && self.next_at.is_some_and(|next| next + PAST < now)
    }
}

#[derive(Serialize, Clone)]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub description: String,
}

impl Choice {
    pub fn new(id: &str, name: &str, description: &str) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            description: description.into(),
        }
    }
}

#[derive(Serialize, Clone)]
pub struct Model {
    #[serde(flatten)]
    pub choice: Choice,
    /// The full name behind a short one such as "opus".
    pub full: String,
    /// How hard it can be told to think, least first.
    pub efforts: Vec<String>,
    /// A newer one took its place.
    pub older: bool,
}

/// What a provider offers in a given folder.
#[derive(Serialize, Default)]
pub struct Catalog {
    pub models: Vec<Model>,
    /// Slash commands and skills; `id` is what follows the slash.
    pub commands: Vec<Choice>,
    /// Tool servers, such as Blender or Roblox Studio.
    pub tools: Vec<Choice>,
}

#[derive(Serialize)]
pub struct ProviderInfo {
    pub id: &'static str,
    pub name: &'static str,
    /// False for placeholder entries that have no adapter yet.
    pub available: bool,
    /// Its chats run on its own computers. They come from there, see `Provider::cloud_chats`, and none start here.
    pub cloud: bool,
    pub modes: Vec<Choice>,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum CloudStatus {
    Idle,
    Working,
    /// It waits for an answer that can only be given in the provider's own app.
    Asking,
    Failed,
}

/// A chat on a provider's own computers, as it stands over there.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CloudChat {
    pub id: String,
    pub title: String,
    /// Milliseconds since 1970.
    pub updated_at: i64,
    pub pinned: bool,
    pub model: String,
    pub effort: String,
    pub status: CloudStatus,
    pub repository: Option<String>,
    pub branch: Option<String>,
    /// Its page in the provider's own app.
    pub link: String,
    /// The chat that started it to work beside it.
    pub parent: Option<String>,
    pub archived: bool,
}

pub enum CloudChange<'a> {
    Title(&'a str),
    Pinned(bool),
    /// Puts it away, which also ends its work, or brings it back.
    Archived(bool),
}

#[derive(Serialize, Default)]
pub struct ProviderStatus {
    pub ready: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub message: Option<String>,
}

#[derive(Clone)]
pub struct HistoryMessage {
    pub role: String,
    pub text: String,
}

/// How a provider picks up what was said before.
#[derive(Clone)]
pub enum Resume {
    /// Its own session, as it reported it in `ProviderEvent::Session`.
    Own(String),
    /// The transcript of a chat that began in another app, which must be left as it is.
    Copy(String),
    /// A copy of a session, or of a transcript, that ends at this entry.
    Until { session: String, entry: String },
}

#[derive(Clone)]
pub struct TurnRequest {
    pub conversation_id: String,
    /// What the chat is called, for showing it in other apps.
    pub title: String,
    pub prompt: String,
    pub images: Vec<PathBuf>,
    /// Where pasted files are kept, which the provider may read without asking.
    pub pasted: PathBuf,
    pub model: String,
    /// "default", or one of the model's `efforts`.
    pub effort: String,
    pub mode: String,
    /// Which of Settings::paces the chat runs at.
    pub pace: String,
    pub setup: Option<ChatSetup>,
    /// What a session that goes on has to hear about a setup that was changed since.
    pub news: Option<String>,
    /// What the chat had scheduled, which a session that goes on takes up again.
    pub schedules: Vec<Schedule>,
    pub cwd: PathBuf,
    pub resume: Option<Resume>,
    /// Which of the owner's accounts to work as; empty for the provider's own.
    pub account: String,
    /// Earlier messages as plain text, for providers that keep no session of their own.
    pub history: Vec<HistoryMessage>,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Decision {
    Allow,
    Always,
    Deny,
}

pub struct PermissionReply {
    pub request_id: String,
    pub decision: Decision,
    /// Told to the model when the decision is Deny.
    pub message: Option<String>,
    /// What was answered to each question, when the model asked some.
    pub answers: BTreeMap<String, String>,
}

/// Something said while a reply is being written.
pub struct Note {
    /// A UUID, when the host wants to hear in `ProviderEvent::Heard` that the model has read it.
    pub id: Option<String>,
    pub text: String,
    pub images: Vec<PathBuf>,
}

/// What can be changed about a chat while a reply is being written.
pub struct Picked {
    pub model: String,
    pub effort: String,
    pub mode: String,
}

/// What tells a turn from others, also after the app has been closed.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Turn {
    pub id: String,
    /// Milliseconds since 1970.
    pub started_at: i64,
}

pub struct TurnControl {
    pub turn: Turn,
    pub cancel: CancellationToken,
    pub replies: UnboundedReceiver<PermissionReply>,
    /// For the model to read after the step it is on.
    pub notes: UnboundedReceiver<Note>,
    pub changes: UnboundedReceiver<Picked>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hunk {
    pub old_start: u64,
    pub new_start: u64,
    /// Unified diff lines, each prefixed with '+', '-' or ' '.
    pub lines: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct FileChange {
    pub path: String,
    pub created: bool,
    pub hunks: Vec<Hunk>,
}

/// A file the model handed over.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SentFile {
    pub name: String,
    /// Where it was as it was sent, which for a chat in the cloud is not on this PC.
    pub path: String,
    /// In bytes.
    pub size: u64,
    /// What it can be fetched by, if it was sent to the cloud.
    pub id: Option<String>,
    pub sha256: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurnSummary {
    pub stopped: bool,
    pub duration_ms: Option<u64>,
    pub output_tokens: Option<u64>,
    /// In dollars at list prices, whatever the owner's plan is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost: Option<f64>,
    /// What that is of the plan, which the host fills in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share: Option<Share>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ProviderEvent {
    Session {
        session_id: String,
    },
    Status {
        text: Option<String>,
    },
    ModeChanged {
        mode: String,
    },
    /// The model has read this note. What follows answers it too.
    Heard {
        id: String,
        /// What it said, for a host that has been closed since.
        text: String,
    },
    /// `parent_id` is the tool call that started the helper writing this, or None for
    /// the main reply. The same goes for `ToolCall`.
    TextDelta {
        text: String,
        parent_id: Option<String>,
    },
    ThinkingDelta {
        text: String,
        parent_id: Option<String>,
    },
    /// A sub-agent began working on the tool call `id`.
    HelperStarted {
        id: String,
        name: String,
        kind: Option<String>,
        /// Milliseconds since 1970.
        at: i64,
    },
    HelperFinished {
        id: String,
        /// "completed", "failed" or "stopped".
        outcome: String,
        report: String,
        at: i64,
    },
    /// Sent once when a tool starts and again when its full input is known.
    ToolCall {
        id: String,
        name: String,
        parent_id: Option<String>,
        input: Option<Value>,
    },
    ToolResult {
        id: String,
        output: String,
        is_error: bool,
        change: Option<FileChange>,
        /// Pictures the tool handed back: `data:` addresses from the provider, which the host
        /// saves and replaces by paths.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        media: Vec<String>,
        /// Files it handed to the owner.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        files: Vec<SentFile>,
    },
    PermissionRequest {
        id: String,
        tool_id: Option<String>,
        tool: String,
        input: Value,
        reason: Option<String>,
        /// Label for the "remember this" choice; None when it does not apply.
        always_label: Option<String>,
    },
    PermissionClosed {
        id: String,
    },
    Raw {
        stream: &'static str,
        line: String,
    },
    /// The host sends exactly one of these two last, from what `run_turn` returned.
    Done {
        summary: TurnSummary,
    },
    Failed {
        message: String,
    },
}

#[async_trait]
pub trait Provider: Send + Sync {
    fn info(&self) -> ProviderInfo;
    async fn status(&self, settings: &Settings) -> ProviderStatus;
    /// What there is in a folder, for `settings.account`.
    async fn catalog(&self, settings: &Settings, cwd: &Path) -> Result<Catalog, String>;
    /// Runs one user turn, streaming events, and returns when the reply is complete,
    /// stopped through `control.cancel`, or failed. Without a prompt, which only happens to chats
    /// in the cloud, it follows what is being written already.
    async fn run_turn(
        &self,
        settings: &Settings,
        request: TurnRequest,
        events: EventSink,
        control: TurnControl,
    ) -> Result<TurnSummary, String>;
    /// Ends one job in the background; `Outside::background` tells once it has ended.
    async fn stop_job(&self, _conversation_id: &str, _job: &str) -> Result<(), String> {
        Err(format!("{} has nothing running in the background.", self.info().name))
    }
    /// Frees anything kept alive for a conversation that is being deleted.
    async fn release(&self, _conversation_id: &str) {}
    /// Puts the files that were changed back to how they were when something was said. `prompt` is its entry
    /// in the session of the request.
    async fn restore_files(&self, _settings: &Settings, _request: &TurnRequest, _prompt: &str) -> Result<(), String> {
        Err(format!("{} keeps no copies of files.", self.info().name))
    }
    /// Called once at startup.
    fn on_outside(&self, _host: Outside) {}
    /// Called after that, to find whatever kept running while the app was closed.
    async fn reattach(&self) {}
    /// Lets the provider's own apps control a chat, and returns the address if there is one.
    /// The request has no prompt; it is there so a process can be started if none is running.
    /// `enabled` is the owner's choice for this chat, or None to go by the setting.
    async fn set_remote_control(
        &self,
        _settings: &Settings,
        _request: &TurnRequest,
        _enabled: Option<bool>,
    ) -> Result<Option<String>, String> {
        Err(format!("{} cannot be controlled from another app.", self.info().name))
    }
    /// The chats an account has in the cloud.
    async fn cloud_chats(&self, _settings: &Settings, _account: &str) -> Result<Vec<CloudChat>, String> {
        Ok(vec![])
    }
    /// One of them, with its messages as the host keeps them. `known` is the `updated_at` of the
    /// messages the host has: if there is nothing newer, None comes in their place. Pictures go in `images`.
    async fn cloud_chat(
        &self,
        _settings: &Settings,
        _account: &str,
        _id: &str,
        _known: Option<i64>,
        _images: &Path,
    ) -> Result<(CloudChat, Option<Vec<Value>>), String> {
        Err(format!("{} has no chats in the cloud.", self.info().name))
    }
    /// Brings files that were sent in a chat in the cloud to a folder on this PC, and returns where
    /// each one is now, by its id. One that did not arrive is left out.
    async fn fetch_files(
        &self,
        _settings: &Settings,
        _account: &str,
        _files: &[SentFile],
        _folder: &Path,
    ) -> Result<HashMap<String, PathBuf>, String> {
        Err(format!("{} has no chats in the cloud.", self.info().name))
    }
    async fn change_cloud_chat(&self, _settings: &Settings, _account: &str, _id: &str, _change: CloudChange<'_>) -> Result<(), String> {
        Err(format!("{} has no chats in the cloud.", self.info().name))
    }
}

pub struct ProviderRegistry(pub Vec<Arc<dyn Provider>>);

impl ProviderRegistry {
    pub fn new() -> Self {
        Self(vec![
            Arc::new(claude_cli::ClaudeCliProvider::default()),
            Arc::new(claude_cloud::ClaudeCloudProvider::default()),
            Arc::new(planned::PlannedProvider::new("openai", "OpenAI-compatible API")),
            Arc::new(planned::PlannedProvider::new("ollama", "Ollama")),
            Arc::new(planned::PlannedProvider::new("gemini", "Gemini")),
        ])
    }

    pub fn all(&self) -> &[Arc<dyn Provider>] {
        &self.0
    }

    pub fn get(&self, id: &str) -> Result<Arc<dyn Provider>, String> {
        self.0
            .iter()
            .find(|p| p.info().id == id)
            .cloned()
            .ok_or_else(|| format!("Unknown provider: {id}"))
    }
}
