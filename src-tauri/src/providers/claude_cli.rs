use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    env, fs,
    hash::{DefaultHasher, Hash, Hasher},
    io, mem,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, Mutex as StdMutex, OnceLock, Weak,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::{
    process::Command,
    sync::{Mutex, mpsc::UnboundedReceiver, oneshot},
    time::{Instant, sleep, sleep_until, timeout},
};

use super::{
    claude_extensions::{self, CHROME}, claude_past::clean, Background, BackgroundJob, BackgroundSink, Catalog, Choice, Decision, EventSink, FileChange, HistoryMessage, Hunk, Model, Note, OWN_TOOLS, Outside, OwnTools, PermissionReply,
    Picked, Provider, ProviderEvent, ProviderInfo, ProviderStatus, RemoteLinks, Resume, Schedule, SentFile, Turn, TurnControl,
    TurnRequest, TurnSummary,
};
use crate::{
    accounts, images,
    job::Limits,
    keeper::{self, Kept, Line, Source},
    pace, setup,
    store::Settings,
    util::now_ms,
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STOP_GRACE: Duration = Duration::from_secs(4);
const IDLE_LIMIT: Duration = Duration::from_secs(600);
const MAX_IDLE: usize = 3;
/// Chats in the Claude app, or with something running in the background, are kept for longer.
const MAX_NEEDED: usize = 16;
const REMOTE: &str = "remote";
const REMOTE_LIMIT: Duration = Duration::from_secs(20);
/// How long to wait for what was said before showing a turn that began without us.
const OPENING_LIMIT: Duration = Duration::from_secs(8);
/// Connectors from claude.ai join the list of tool servers a moment after the start.
const CONNECTORS_DELAY: Duration = Duration::from_secs(1);
const BYPASS: &str = "bypassPermissions";
const AUTO: &str = "auto";
/// How long a message sent in between may take to be read once Claude has nothing else to do.
const HEARD_LIMIT: Duration = Duration::from_secs(10);
/// Once this long without a word, a chat that was found again has said all it had to say from before.
const CAUGHT_UP: Duration = Duration::from_millis(500);
/// Goes along with such a message, because Claude takes a step that was cut off for one that was refused.
const CUT_IN: &str = "<system-reminder>\nThe user sent this while you were working, which cut off the step you were on. That was \
    not a refusal. Take in what they say, then carry on with what you were doing, and run that step again if you still \
    need it, unless they ask for something else instead.\n</system-reminder>";
/// What the CLI says when a chat, or the place in it, cannot be gone on from.
const GONE: [&str; 2] = ["No conversation found", "No message found"];
const NO_COPIES: &str = "Claude has no copies of the files from back then. It keeps them for chats that went on since ClankerGUI 0.13. \
    Send it again without putting the files back.";
/// Goes back when a question was waved through without an answer.
const NO_ANSWER: &str = "No preference. Decide yourself, and say what you chose.";
const MAX_OUTPUT: usize = 20_000;
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
/// Models an older Claude Code runs by their full name, but does not list because they came later.
/// shortcut: a fixed list, add to it when a new model comes out before people have updated Claude Code
const NEWER: [(&str, &str, &str); 2] = [
    ("claude-opus-5-6", "Opus 5.6", "For complex work and everyday tasks"),
    ("claude-sonnet-5-6", "Sonnet 5.6", "Most efficient for simpler tasks"),
];
pub const NOT_FOUND: &str = "The claude command was not found. Install Claude Code, or set its location in Settings.";

#[derive(Serialize, Deserialize, Clone)]
struct Launch {
    exe: PathBuf,
    cwd: PathBuf,
    /// Where the account's sign-in is, if it is not Claude Code's own.
    #[serde(default)]
    sign_in: Option<PathBuf>,
    model: String,
    effort: String,
    mode: String,
    pace: String,
    limits: Limits,
    own_cpu: Option<u32>,
    /// House rules and pace, on top of Claude's own instructions.
    instructions: String,
    /// What the chat may and may not do, as command line options.
    rules: Vec<String>,
    /// It has the app's own tools, which versions before 0.10 did not give out.
    #[serde(default)]
    own_tools: bool,
}

/// What the app has to know to go on with a chat it finds still running.
#[derive(Serialize, Deserialize)]
struct About {
    chat: String,
    launch: Launch,
    told: Option<String>,
    shared: bool,
    link: Option<String>,
    /// How many jobs and schedules there are. It is all that versions before 0.6 wrote down.
    background: usize,
    #[serde(default)]
    jobs: Vec<BackgroundJob>,
    #[serde(default)]
    schedules: Vec<Schedule>,
    #[serde(default)]
    spent: Option<f64>,
    /// The reply being written, if there is one, and whether everything since belongs to it.
    turn: Option<Turn>,
    begun: bool,
}

/// Dropping it ends Claude. When the app itself closes nothing is dropped, and Claude runs on.
struct Session {
    launch: Launch,
    kept: Arc<Kept>,
    output: UnboundedReceiver<Line>,
    /// The instructions Claude last heard; None when that is not known.
    told: Option<String>,
    id: String,
    links: RemoteLinks,
    /// Remote Control was asked for, whether or not it has answered yet.
    shared: bool,
    /// Its answer: the chat's place in the Claude app, or why there is none.
    link: Option<Result<Link, String>>,
    /// What goes on after a reply has ended, and who hears of it.
    background: Background,
    beside: BackgroundSink,
    /// What the process has cost up to its last reply, in dollars; None when that is not known.
    spent: Option<f64>,
    /// Calls that make, list or remove schedules, until their answer comes.
    scheduling: HashMap<String, Value>,
    /// The mode to go back to if Claude refuses the one it was just given.
    mode_before: String,
    /// Answers the app's own tools.
    tools: OwnTools,
    /// For a chat that was found again: what it said to them that may have been answered before, by request.
    unanswered: Option<HashMap<String, Value>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.kept.end();
        if !self.background.is_empty() {
            let schedules = mem::take(&mut self.background.schedules);
            (self.beside)(&self.id, Background { schedules, asleep: true, ..Default::default() });
        }
    }
}

/// A chat's place in the Claude app. The host hears of it when it appears and when it goes,
/// however that happens.
struct Link {
    id: String,
    url: String,
    report: RemoteLinks,
}

impl Drop for Link {
    fn drop(&mut self) {
        (self.report)(&self.id, None);
    }
}

/// A session between turns. A task listens to it all the while, because the Claude app or a
/// finished background task can start a turn without us.
struct Idle {
    number: u64,
    since: Instant,
    needed: bool,
    hand_over: oneshot::Sender<oneshot::Sender<Session>>,
}

/// Keeps each conversation's CLI process alive between turns, because starting one
/// takes seconds while a follow-up turn on a live one starts in milliseconds.
#[derive(Default)]
pub struct ClaudeCliProvider(Arc<Sessions>);

#[derive(Default)]
struct Sessions {
    idle: Mutex<HashMap<String, Idle>>,
    counter: AtomicU64,
    outside: OnceLock<Outside>,
    /// Chats with a turn of ours under way.
    busy: StdMutex<HashSet<String>>,
    /// The process of each chat, for what has to reach it at any time.
    kept: StdMutex<HashMap<String, Weak<Kept>>>,
    /// Chats put in the Claude app, or kept out of it, one by one.
    sharing: StdMutex<HashMap<String, bool>>,
    /// The tool servers Claude loads in each folder, for each account.
    servers: StdMutex<HashMap<(PathBuf, String), Vec<String>>>,
}

/// One turn's end. A session that is not reusable takes the helpers still at work with it.
struct Ended {
    summary: TurnSummary,
    reusable: bool,
}

impl Ended {
    fn stopped() -> Self {
        Self { summary: TurnSummary { stopped: true, ..Default::default() }, reusable: false }
    }
}

pub fn find_claude(settings: &Settings) -> Option<PathBuf> {
    if let Some(path) = settings.claude_path.as_deref().filter(|p| !p.trim().is_empty()) {
        return Some(PathBuf::from(path.trim().trim_matches('"'))).filter(|p| p.is_file());
    }
    let path = env::var_os("PATH").unwrap_or_default();
    let mut folders: Vec<PathBuf> = env::split_paths(&path).collect();
    // Default install locations, for when PATH changed after Windows signed in.
    folders.extend(env::var_os("USERPROFILE").map(|p| Path::new(&p).join(".local\\bin")));
    folders.extend(env::var_os("APPDATA").map(|p| Path::new(&p).join("npm")));
    folders
        .iter()
        .flat_map(|folder| ["claude.exe", "claude.cmd"].map(|name| folder.join(name)))
        .find(|p| p.is_file())
}

pub fn command(exe: &Path) -> Command {
    let mut command = Command::new(exe);
    command
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Started from inside a Claude Code session, the app inherits variables that would
    // make the CLI act as a child of that session.
    if env::var_os("CLAUDECODE").is_some() {
        for (key, _) in env::vars_os() {
            let name = key.to_string_lossy();
            if name == "CLAUDECODE"
                || name == "CLAUDE_PID"
                || name.starts_with("CLAUDE_CODE_")
                || name.starts_with("CLAUDE_AGENT_SDK_")
            {
                command.env_remove(&key);
            }
        }
    }
    // Claude keeps a copy of each file before it changes it, for `restore_files`.
    command.env("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "true");
    command
}

async fn start(launch: Launch, extra: &[&str]) -> Result<Session, String> {
    let usual = ["--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"];
    let args = usual.iter().chain(extra).map(|arg| arg.to_string()).collect();
    let (kept, output, _) = keeper::start(&launch.exe, &launch.cwd, args, launch.sign_in.clone(), launch.limits).await?;
    let account = accounts::owner(launch.sign_in.as_deref());
    Ok(Session {
        mode_before: launch.mode.clone(),
        launch,
        kept,
        output,
        told: None,
        id: String::new(),
        links: Arc::new(|_, _| {}),
        shared: false,
        link: None,
        background: Background { account, ..Default::default() },
        beside: Arc::new(|_, _| {}),
        spent: Some(0.0),
        scheduling: HashMap::new(),
        tools: Arc::new(|_, _| Value::Null),
        unanswered: None,
    })
}

/// In a file because a .cmd launcher cannot take an argument with line breaks or quotes. Named
/// after its content, so chats starting together never write over each other's.
fn argument_file(text: &str, extension: &str) -> io::Result<String> {
    let mut hasher = DefaultHasher::new();
    text.hash(&mut hasher);
    let path = env::temp_dir().join(format!("clankergui-{:x}.{extension}", hasher.finish()));
    if fs::read(&path).ok().as_deref() != Some(text.as_bytes()) {
        fs::write(&path, text)?;
    }
    Ok(path.to_string_lossy().into_owned())
}

/// Tools the owner has in the Claude app and Claude Code leaves out, as command line options.
/// `chosen` are the servers a chat is limited to, if it is.
fn more_tools(servers: &Map<String, Value>, chosen: Option<&Vec<String>>) -> Vec<String> {
    let mut options = vec![];
    // A chat without them is better than none.
    if !servers.is_empty() && let Ok(file) = argument_file(&json!({ "mcpServers": servers }).to_string(), "json") {
        options.extend(["--mcp-config".into(), file]);
    }
    if claude_extensions::chrome() && chosen.is_none_or(|chosen| chosen.iter().any(|name| name == CHROME)) {
        options.push("--chrome".into());
    }
    options
}

async fn start_chat(launch: Launch, conversation_id: &str, resume: Option<&Resume>) -> Result<Session, String> {
    let (model, mode, rules) = (launch.model.clone(), launch.mode.clone(), launch.rules.clone());
    let effort = launch.effort.clone();
    let instructions = argument_file(&launch.instructions, "md")
        .map_err(|e| format!("Could not pass on your house rules: {e}"))?;
    let own_tools = json!({ "mcpServers": { OWN_TOOLS: { "type": "sdk", "name": OWN_TOOLS } } });
    let own_tools = launch.own_tools.then(|| argument_file(&own_tools.to_string(), "json").ok()).flatten();
    let allowed = format!("mcp__{OWN_TOOLS}");
    let mut args = vec![
        "--include-partial-messages",
        "--forward-subagent-text",
        // Without this, a message sent from the Claude app starts a turn but is not shown.
        "--replay-user-messages",
        "--permission-prompt-tool",
        "stdio",
        "--permission-mode",
        &mode,
        // Changes nothing by itself, but without it nobody can switch to bypassing later on.
        "--allow-dangerously-skip-permissions",
        "--append-system-prompt-file",
        &instructions,
    ];
    args.extend(rules.iter().map(String::as_str));
    if let Some(file) = &own_tools {
        args.extend(["--mcp-config", file, "--allowedTools", &allowed]);
    }
    if model != "default" {
        args.extend(["--model", &model]);
    }
    if effort != "default" {
        args.extend(["--effort", &effort]);
    }
    match resume {
        Some(Resume::Own(id)) => args.extend(["--resume", id]),
        Some(Resume::Copy(transcript)) => args.extend(["--resume", transcript, "--fork-session"]),
        Some(Resume::Until { session, entry }) => args.extend(["--resume", session, "--fork-session", "--resume-session-at", entry]),
        None => {}
    }
    let mut session = start(launch, &args).await?;
    // A resumed chat keeps the system prompt of its first message, whatever is passed here.
    session.told = resume.is_none().then(|| session.launch.instructions.clone());
    pace::track(conversation_id, &session.launch.pace, session.launch.own_cpu, &session.kept);
    session.id = conversation_id.into();
    Ok(session)
}

impl Session {
    async fn send(&mut self, message: Value) -> Result<(), String> {
        self.kept.say(message.to_string())
    }

    /// Leaves word of where this chat stands, for when the app finds it again. `clear` forgets
    /// what was said so far, because the app has taken it all in.
    fn note_down(&self, turn: Option<&Turn>, begun: bool, clear: bool) {
        let about = About {
            chat: self.id.clone(),
            launch: self.launch.clone(),
            told: self.told.clone(),
            shared: self.shared,
            link: self.link.as_ref().and_then(|link| link.as_ref().ok()).map(|link| link.url.clone()),
            background: self.background.jobs.len() + self.background.schedules.len(),
            jobs: self.background.jobs.clone(),
            schedules: self.background.schedules.clone(),
            spent: self.spent,
            turn: turn.cloned(),
            begun,
        };
        self.kept.about(json!(about), clear);
    }

    /// Takes in what the app itself said, which matters when a turn is followed again from its start.
    fn echo(&mut self, request: &Value) {
        let text = |value: &Value| value.as_str().unwrap_or("default").to_string();
        match request["subtype"].as_str().unwrap_or_default() {
            "set_permission_mode" => self.launch.mode = mode_id(&text(&request["mode"])),
            "set_model" => self.launch.model = text(&request["model"]),
            "apply_flag_settings" => self.launch.effort = text(&request["settings"]["effortLevel"]),
            _ => {}
        }
    }

    async fn control(&mut self, id: &str, request: Value) -> Result<(), String> {
        self.send(json!({ "type": "control_request", "request_id": id, "request": request })).await
    }

    /// The answer to a request, for a session that has nothing else to say.
    async fn ask(&mut self, id: &str, request: Value) -> Option<Value> {
        self.control(id, request).await.ok()?;
        let answer = async {
            while let Some(line) = self.output.recv().await {
                let answer = &parse(&line)["response"];
                if answer["request_id"] == id {
                    return Some(answer["response"].clone());
                }
            }
            None
        };
        timeout(Duration::from_secs(30), answer).await.ok().flatten()
    }

    /// Takes over what was picked for the chat since its process started. An effort can be given
    /// but not taken back, so returning to the default waits for the next start.
    async fn follow(&mut self, picked: &Picked) -> Result<(), String> {
        let Picked { model, effort, mode } = picked;
        if *mode != self.launch.mode {
            self.control("mode", json!({ "subtype": "set_permission_mode", "mode": cli_mode(mode) })).await?;
            self.mode_before = mem::replace(&mut self.launch.mode, mode.clone());
        }
        if *model != self.launch.model {
            let name = (model != "default").then_some(model);
            self.control("model", json!({ "subtype": "set_model", "model": name })).await?;
            self.launch.model = model.clone();
        }
        if *effort != self.launch.effort && effort != "default" {
            let settings = json!({ "effortLevel": effort });
            self.control("effort", json!({ "subtype": "apply_flag_settings", "settings": settings })).await?;
            self.launch.effort = effort.clone();
        }
        Ok(())
    }

    fn is_alive(&self) -> bool {
        self.kept.is_open()
    }

    /// Puts the chat in the Claude app under this title, or takes it out again.
    async fn share(&mut self, title: Option<&str>) -> Result<(), String> {
        if title.is_some() == self.shared {
            return Ok(());
        }
        self.shared = title.is_some();
        self.link = None;
        let request = json!({ "subtype": "remote_control", "enabled": self.shared, "name": title });
        self.control(REMOTE, request).await
    }

    /// Whether something would be lost if the process ended now.
    fn is_needed(&self) -> bool {
        !self.background.is_empty() || matches!(self.link, Some(Ok(_)))
    }

    /// Follows what outlives a single turn. `at` is when it was said.
    fn notice(&mut self, message: &Value, at: i64) {
        let before = self.background.clone();
        follow_background(&mut self.background, &mut self.scheduling, message, at);
        if self.background != before {
            (self.beside)(&self.id, self.background.clone());
        }
        let answer = &message["response"];
        match (message["type"].as_str().unwrap_or_default(), message["subtype"].as_str().unwrap_or_default()) {
            // Summarizing or clearing a chat can drop what it was told since it started.
            (_, "compact_boundary") | ("conversation_reset", _) => self.told = None,
            ("system", "bridge_state") => {
                let up = ["ready", "connecting", "connected", "reconnecting"];
                if self.link.is_some() && !up.contains(&message["state"].as_str().unwrap_or_default()) {
                    self.link = None;
                    self.shared = false;
                }
            }
            ("control_request", _) if message["request"]["subtype"] == "mcp_message" => match &mut self.unanswered {
                Some(calls) => _ = calls.insert(message["request_id"].as_str().unwrap_or_default().into(), message.clone()),
                None => self.serve(message),
            },
            ("control_response", _) if self.shared && answer["request_id"] == REMOTE => {
                self.link = Some(match answer["response"]["session_url"].as_str() {
                    Some(url) => {
                        (self.links)(&self.id, Some(url.into()));
                        Ok(Link { id: self.id.clone(), url: url.into(), report: self.links.clone() })
                    }
                    None => Err(answer["error"].as_str().unwrap_or("Remote Control is not available.").into()),
                });
            }
            _ => {}
        }
    }

    /// Answers something that was said to the app's own tools.
    fn serve(&self, message: &Value) {
        let answer = (self.tools)(&self.id, &message["request"]["message"]);
        let id = message["request_id"].as_str().unwrap_or_default();
        let _ = self.kept.say(control_response("success", id, "response", json!({ "mcp_response": answer })).to_string());
    }

    /// Holds a turn that began without us until it is clear what was said to start it.
    async fn opening(&mut self, first: Line) -> (VecDeque<Line>, Option<String>) {
        let mut held = VecDeque::from([first]);
        let until = Instant::now() + OPENING_LIMIT;
        while let Ok(Some(line)) = tokio::time::timeout_at(until, self.output.recv()).await {
            let message = parse(&line);
            held.push_back(line);
            let kind = message["type"].as_str().unwrap_or_default();
            if ["user", "assistant", "result"].contains(&kind) {
                return (held, outside_prompt(&message));
            }
        }
        (held, None)
    }
}

/// What Claude said. Anything else, such as stderr, becomes null and matches nothing.
fn parse(line: &Line) -> Value {
    if line.from == Source::Out { serde_json::from_str(&line.text).unwrap_or_default() } else { Value::Null }
}

/// Commands and sub-agents that go on in the background, from the message that lists all of them.
fn background_tasks(message: &Value) -> impl Iterator<Item = &Value> {
    message["tasks"].as_array().into_iter().flatten().filter(|task| task["ambient"] != true)
}

pub fn count_background(message: &Value) -> usize {
    background_tasks(message).count()
}

fn follow_background(now: &mut Background, scheduling: &mut HashMap<String, Value>, message: &Value, at: i64) {
    now.schedules.retain(|schedule| !schedule.is_over(at));
    let text = |value: &Value| value.as_str().unwrap_or_default().to_string();
    let blocks = || message["message"]["content"].as_array().into_iter().flatten();
    match message["type"].as_str().unwrap_or_default() {
        "system" if message["subtype"] == "background_tasks_changed" => {
            let old = mem::take(&mut now.jobs);
            let job = |task: &Value| {
                let id = text(&task["task_id"]);
                let started_at = old.iter().find(|job| job.id == id).map_or(at, |job| job.started_at);
                BackgroundJob { id, kind: text(&task["task_type"]), description: text(&task["description"]), started_at }
            };
            now.jobs = background_tasks(message).map(job).collect();
        }
        "assistant" => {
            let calls = blocks().filter(|block| block["name"].as_str().is_some_and(|name| name.starts_with("Cron")));
            scheduling.extend(calls.map(|call| (text(&call["id"]), call.clone())));
        }
        "user" => {
            for result in blocks().filter(|block| block["type"] == "tool_result") {
                let Some(call) = scheduling.remove(result["tool_use_id"].as_str().unwrap_or_default()) else { continue };
                if result["is_error"] == true {
                    continue;
                }
                let (asked, answer) = (&call["input"], &message["tool_use_result"]);
                let schedule = |said: &Value, about: &Value| Schedule {
                    id: text(&said["id"]),
                    cron: text(&about["cron"]),
                    text: text(&said["humanSchedule"]),
                    prompt: text(&about["prompt"]),
                    recurring: said["recurring"] == true,
                    next_at: said["nextFireAt"].as_i64(),
                };
                match call["name"].as_str().unwrap_or_default() {
                    "CronCreate" => {
                        let new = schedule(answer, asked);
                        now.schedules.retain(|old| old.id != new.id);
                        now.schedules.push(new);
                    }
                    "CronDelete" => now.schedules.retain(|old| asked["id"] != old.id.as_str()),
                    "CronList" if answer["jobs"].is_array() => {
                        let all = answer["jobs"].as_array().into_iter().flatten();
                        now.schedules = all.map(|job| schedule(job, job)).collect();
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

/// What a person or another chat said to start a turn. None for the CLI's own notices.
fn outside_prompt(message: &Value) -> Option<String> {
    if message["type"] != "user" || !message["parent_tool_use_id"].is_null() {
        return None;
    }
    let text = match message["origin"]["kind"].as_str() {
        Some("human") | None => clean(&content_text(&message["message"]["content"])),
        Some("peer") => message["origin"]["body"].as_str()?.to_string(),
        Some(_) => return None,
    };
    (!text.trim().is_empty()).then_some(text)
}

fn prompt_with_history(prompt: &str, history: &[HistoryMessage]) -> String {
    if history.is_empty() {
        return prompt.to_string();
    }
    let earlier: String = history
        .iter()
        .map(|m| format!("[{}]\n{}\n\n", m.role, m.text))
        .collect();
    format!("<earlier_conversation>\n{earlier}</earlier_conversation>\n\n{prompt}")
}

/// Images too large for the API are left out here; their paths are in the prompt, so
/// Claude can still open them itself.
/// The notes stay apart from the prompt, which may be a slash command.
fn message_content(notes: [Option<String>; 2], prompt: String, paths: &[PathBuf]) -> Value {
    let texts = notes.into_iter().flatten().chain([prompt]).map(|text| json!({ "type": "text", "text": text }));
    let images = paths
        .iter()
        .filter_map(|path| images::load(path))
        .map(|(kind, data)| {
            let source = json!({ "type": "base64", "media_type": kind, "data": data });
            json!({ "type": "image", "source": source })
        });
    Value::Array(texts.chain(images).collect())
}

fn result_error(result: &Value) -> Option<String> {
    if result["is_error"] != true {
        return None;
    }
    let errors: Vec<&str> = result["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    Some(match result["result"].as_str() {
        Some(text) if !text.is_empty() => text.to_string(),
        _ if !errors.is_empty() => errors.join("\n"),
        _ => "Claude stopped with an error.".to_string(),
    })
}

struct PendingPermission {
    /// It asks because of a rule, such as the chat's setup, and not because Claude Code itself finds it risky.
    by_rule: bool,
    tool: String,
    input: Value,
    suggestions: Vec<Value>,
}

/// Turns the CLI's stream-json messages into `ProviderEvent`s.
#[derive(Default)]
pub struct Translator {
    streamed: HashSet<String>,
    /// Sub-agents still at work, by task id.
    helpers: HashSet<String>,
    after_text: bool,
    /// Reads show a file that is there already, so what they hand back is not kept.
    reads: HashSet<String>,
    /// When the message being translated came.
    now: i64,
    /// The app came in halfway through a message. Its fragments are of no use, and it also comes whole.
    midway: bool,
    pending: HashMap<String, PendingPermission>,
}

/// The CLI takes "manual" as a flag but calls the same mode "default" in messages.
fn cli_mode(mode: &str) -> &str {
    if mode == "manual" { "default" } else { mode }
}

pub fn mode_id(cli_mode: &str) -> String {
    if cli_mode == "default" { "manual" } else { cli_mode }.to_string()
}

fn clip(text: String) -> String {
    match text.char_indices().nth(MAX_OUTPUT) {
        Some((end, _)) => format!("{}\n… output shortened", &text[..end]),
        None => text,
    }
}

pub fn content_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .map(|b| match b["text"].as_str() {
                Some(text) => text.to_string(),
                None => format!("[{}]", b["type"].as_str().unwrap_or("content")),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// The pictures in a message, as `data:` addresses.
pub fn pictures(content: &Value) -> Vec<String> {
    let sources = content.as_array().into_iter().flatten().filter(|b| b["type"] == "image").map(|b| &b["source"]);
    let picture = |s: &Value| Some(format!("data:{};base64,{}", s["media_type"].as_str()?, s["data"].as_str()?));
    sources.filter_map(picture).collect()
}

fn file_change(result: &Value) -> Option<FileChange> {
    let path = result["filePath"].as_str()?.to_string();
    let patch = result["structuredPatch"].as_array()?;
    let created = result["type"] == "create";
    let hunks = if created {
        let content = result["content"].as_str()?;
        vec![Hunk {
            old_start: 0,
            new_start: 1,
            lines: content.lines().map(|l| format!("+{l}")).collect(),
        }]
    } else {
        patch
            .iter()
            .map(|h| Hunk {
                old_start: h["oldStart"].as_u64().unwrap_or(0),
                new_start: h["newStart"].as_u64().unwrap_or(0),
                lines: h["lines"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|l| l.as_str().map(String::from))
                    .collect(),
            })
            .collect()
    };
    Some(FileChange { path, created, hunks })
}

/// What a tool such as SendUserFile handed over.
fn sent_files(result: &Value) -> Vec<SentFile> {
    let text = |value: &Value| value.as_str().map(String::from);
    let file = |file: &Value| {
        let path = text(&file["path"])?;
        let name = path.rsplit(['/', '\\']).next().filter(|name| !name.is_empty())?.to_string();
        // It goes back to Claude Code, and into the name of a file.
        let id = text(&file["file_uuid"]).filter(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'));
        Some(SentFile { name, path, size: file["size"].as_u64()?, id, sha256: text(&file["content_sha256"]) })
    };
    result["attachments"].as_array().into_iter().flatten().filter_map(file).collect()
}

fn always_label(suggestions: &[Value]) -> Option<String> {
    let first = suggestions.first()?;
    Some(match first["type"].as_str()? {
        "setMode" => "Allow all edits in this chat".to_string(),
        "addDirectories" => "Allow this folder in this chat".to_string(),
        "addRules" => {
            let rule = &first["rules"][0];
            let tool = rule["toolName"].as_str()?;
            match rule["ruleContent"].as_str() {
                Some(content) => format!("Always allow {tool}({content}) in this chat"),
                None => format!("Always allow {tool} in this chat"),
            }
        }
        _ => return None,
    })
}

impl Translator {
    fn translate(&mut self, message: &Value) -> Vec<ProviderEvent> {
        match message["type"].as_str().unwrap_or_default() {
            "system" => self.system(message),
            "stream_event" if message["parent_tool_use_id"].is_null() => {
                self.stream_event(&message["event"])
            }
            "assistant" => self.assistant(message),
            "user" => self.tool_results(message),
            "control_request" => self.permission_request(message),
            "control_cancel_request" => {
                let id = message["request_id"].as_str().unwrap_or_default();
                self.pending.remove(id);
                vec![ProviderEvent::PermissionClosed { id: id.into() }]
            }
            _ => vec![],
        }
    }

    fn system(&mut self, message: &Value) -> Vec<ProviderEvent> {
        match message["subtype"].as_str().unwrap_or_default() {
            "init" => message["session_id"]
                .as_str()
                .map(|id| ProviderEvent::Session { session_id: id.into() })
                .into_iter()
                .collect(),
            "status" => {
                let mut events = vec![];
                if let Some(mode) = message["permissionMode"].as_str() {
                    events.push(ProviderEvent::ModeChanged { mode: mode_id(mode) });
                }
                if message["status"] == "compacting" {
                    let text = Some("Summarizing earlier messages".into());
                    events.push(ProviderEvent::Status { text });
                }
                events
            }
            "task_started" if message["task_type"] == "local_agent" => {
                let Some(id) = message["tool_use_id"].as_str() else {
                    return vec![];
                };
                self.helpers.insert(message["task_id"].as_str().unwrap_or_default().into());
                vec![ProviderEvent::HelperStarted {
                    id: id.into(),
                    name: message["description"].as_str().unwrap_or("Helper").into(),
                    kind: message["subagent_type"].as_str().map(String::from),
                    at: self.now,
                }]
            }
            "task_notification" => {
                let known = self.helpers.remove(message["task_id"].as_str().unwrap_or_default());
                match message["tool_use_id"].as_str() {
                    Some(id) if known => vec![ProviderEvent::HelperFinished {
                        id: id.into(),
                        outcome: message["status"].as_str().unwrap_or("completed").into(),
                        report: clip(message["summary"].as_str().unwrap_or_default().into()),
                        at: self.now,
                    }],
                    _ => vec![],
                }
            }
            "api_retry" => vec![ProviderEvent::Status {
                text: Some(format!(
                    "Service is busy, retrying ({} of {})",
                    message["attempt"], message["max_retries"]
                )),
            }],
            _ => vec![],
        }
    }

    fn stream_event(&mut self, event: &Value) -> Vec<ProviderEvent> {
        self.midway &= event["type"] != "message_start";
        if self.midway {
            return vec![];
        }
        match event["type"].as_str().unwrap_or_default() {
            "message_start" => {
                if let Some(id) = event["message"]["id"].as_str() {
                    self.streamed.insert(id.into());
                }
                vec![ProviderEvent::Status { text: None }]
            }
            "content_block_start" => {
                let block = &event["content_block"];
                match block["type"].as_str().unwrap_or_default() {
                    "thinking" => {
                        self.after_text = false;
                        vec![ProviderEvent::Status { text: Some("Thinking".into()) }]
                    }
                    "tool_use" => vec![self.tool_call(block, None, false)],
                    "text" => {
                        let mut events = vec![ProviderEvent::Status { text: None }];
                        if std::mem::replace(&mut self.after_text, true) {
                            events.push(ProviderEvent::TextDelta { text: "\n\n".into(), parent_id: None });
                        }
                        events
                    }
                    _ => vec![],
                }
            }
            "content_block_delta" => {
                let delta = &event["delta"];
                let text = |key: &str| delta[key].as_str().filter(|t| !t.is_empty()).map(String::from);
                match delta["type"].as_str().unwrap_or_default() {
                    "text_delta" => text("text").map(|text| ProviderEvent::TextDelta { text, parent_id: None }),
                    "thinking_delta" => {
                        text("thinking")
                            .map(|text| ProviderEvent::ThinkingDelta { text, parent_id: None })
                    }
                    _ => None,
                }
                .into_iter()
                .collect()
            }
            _ => vec![],
        }
    }

    fn tool_call(&mut self, block: &Value, parent: Option<&str>, complete: bool) -> ProviderEvent {
        if parent.is_none() {
            self.after_text = false;
        }
        if block["name"] == "Read" {
            self.reads.extend(block["id"].as_str().map(String::from));
        }
        ProviderEvent::ToolCall {
            id: block["id"].as_str().unwrap_or_default().into(),
            name: block["name"].as_str().unwrap_or_default().into(),
            parent_id: parent.map(String::from),
            input: complete.then(|| block["input"].clone()),
        }
    }

    pub fn assistant(&mut self, message: &Value) -> Vec<ProviderEvent> {
        // API errors are repeated in the final result, which reports them.
        if message["error"].is_string() {
            return vec![];
        }
        let parent = message["parent_tool_use_id"].as_str();
        let id = message["message"]["id"].as_str().unwrap_or_default();
        let streamed = self.streamed.contains(id);
        let mut events = vec![];
        for block in message["message"]["content"].as_array().into_iter().flatten() {
            match block["type"].as_str().unwrap_or_default() {
                "tool_use" => events.push(self.tool_call(block, parent, true)),
                "text" if parent.is_none() && !streamed => {
                    let gap = if std::mem::replace(&mut self.after_text, true) { "\n\n" } else { "" };
                    let text = format!("{gap}{}", block["text"].as_str().unwrap_or_default());
                    events.push(ProviderEvent::TextDelta { text, parent_id: None });
                }
                // Helpers send whole messages, never fragments.
                kind @ ("text" | "thinking") if parent.is_some() => {
                    let body = block[kind].as_str().unwrap_or_default();
                    if body.is_empty() {
                        continue;
                    }
                    let (text, parent_id) = (format!("\n\n{body}"), parent.map(String::from));
                    events.push(match kind {
                        "text" => ProviderEvent::TextDelta { text, parent_id },
                        _ => ProviderEvent::ThinkingDelta { text, parent_id },
                    });
                }
                _ => {}
            }
        }
        events
    }

    pub fn tool_results(&mut self, message: &Value) -> Vec<ProviderEvent> {
        message["message"]["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "tool_result")
            .flat_map(|block| {
                let id = block["tool_use_id"].as_str().unwrap_or_default();
                let result = &message["tool_use_result"];
                // The questions come back with their answers, which then show in their place.
                let answered = (result["questions"].is_array() && result["answers"].is_object()).then(|| ProviderEvent::ToolCall {
                    id: id.into(),
                    name: setup::QUESTIONS.into(),
                    parent_id: message["parent_tool_use_id"].as_str().map(String::from),
                    input: Some(result.clone()),
                });
                let result = ProviderEvent::ToolResult {
                    id: id.into(),
                    output: clip(content_text(&block["content"])),
                    is_error: block["is_error"] == true,
                    change: file_change(result),
                    media: if self.reads.contains(id) { vec![] } else { pictures(&block["content"]) },
                    files: sent_files(result),
                };
                answered.into_iter().chain([result])
            })
            .collect()
    }

    fn permission_request(&mut self, message: &Value) -> Vec<ProviderEvent> {
        let request = &message["request"];
        if request["subtype"] != "can_use_tool" {
            return vec![];
        }
        let id = message["request_id"].as_str().unwrap_or_default().to_string();
        let suggestions: Vec<Value> = match request["suppress_always_allow_rule"] == true {
            true => vec![],
            false => request["permission_suggestions"].as_array().cloned().unwrap_or_default(),
        };
        let event = ProviderEvent::PermissionRequest {
            id: id.clone(),
            tool_id: request["tool_use_id"].as_str().map(String::from),
            tool: request["tool_name"].as_str().unwrap_or_default().into(),
            input: request["input"].clone(),
            reason: request["decision_reason"].as_str().map(String::from),
            always_label: always_label(&suggestions),
        };
        let input = request["input"].clone();
        let tool = request["tool_name"].as_str().unwrap_or_default().into();
        let by_rule = request["decision_reason_type"] == "rule";
        self.pending.insert(id, PendingPermission { by_rule, tool, input, suggestions });
        vec![event]
    }

    /// Says yes to all that waits for it, once nothing has to be asked any more, or only to what a rule asks.
    /// A plan and a question are more than that, and stay.
    fn waive(&mut self, only_rules: bool) -> Vec<Value> {
        let own = ["ExitPlanMode", setup::QUESTIONS];
        let goes = |pending: &PendingPermission| !own.contains(&pending.tool.as_str()) && (pending.by_rule || !only_rules);
        let waived: Vec<String> = self.pending.iter().filter(|(_, pending)| goes(pending)).map(|(id, _)| id.clone()).collect();
        let allow = |request_id| PermissionReply { request_id, decision: Decision::Allow, message: None, answers: BTreeMap::new() };
        waived.into_iter().filter_map(|id| self.permission_response(&allow(id))).collect()
    }

    fn permission_response(&mut self, reply: &PermissionReply) -> Option<Value> {
        let mut pending = self.pending.remove(&reply.request_id)?;
        if pending.tool == setup::QUESTIONS {
            answer(&mut pending.input, &reply.answers);
        }
        let response = match reply.decision {
            Decision::Deny => json!({
                "behavior": "deny",
                "message": reply.message.as_deref().unwrap_or("The user declined this action.")
            }),
            Decision::Allow => json!({ "behavior": "allow", "updatedInput": pending.input }),
            Decision::Always => {
                let updates: Vec<Value> = pending
                    .suggestions
                    .into_iter()
                    .map(|mut s| {
                        s["destination"] = json!("session");
                        s
                    })
                    .collect();
                json!({
                    "behavior": "allow",
                    "updatedInput": pending.input,
                    "updatedPermissions": updates
                })
            }
        };
        Some(control_response("success", &reply.request_id, "response", response))
    }
}

/// Claude gets its own questions back, with what was answered to each.
fn answer(input: &mut Value, answers: &BTreeMap<String, String>) {
    let asked = input["questions"].as_array().into_iter().flatten().filter_map(|question| question["question"].as_str());
    let given: Map<String, Value> = asked.filter_map(|asked| Some((asked.into(), json!(answers.get(asked)?)))).collect();
    if given.is_empty() {
        input["response"] = json!(NO_ANSWER);
    }
    input["answers"] = Value::Object(given);
}

fn control_response(subtype: &str, request_id: &str, key: &str, value: Value) -> Value {
    json!({
        "type": "control_response",
        "response": { "subtype": subtype, "request_id": request_id, key: value }
    })
}

impl Sessions {
    async fn take_idle(&self, conversation_id: &str, launch: &Launch) -> Option<Session> {
        let idle = self.idle.lock().await.remove(conversation_id)?;
        let (taker, handed_over) = oneshot::channel();
        idle.hand_over.send(taker).ok()?;
        let mut session = handed_over.await.ok()?;
        let old = &session.launch;
        let effort_dropped = old.effort != launch.effort && launch.effort == "default";
        let moved = old.exe != launch.exe || old.cwd != launch.cwd || old.sign_in != launch.sign_in;
        // One from before the app had tools of its own goes without them for as long as something runs in it.
        let lacks_tools = old.own_tools != launch.own_tools && session.background.is_empty();
        // The same goes for one from before Claude could ask questions.
        let rules = if session.background.is_empty() { old.rules.clone() } else { setup::with_questions(&old.rules) };
        let start_changed = moved || lacks_tools || rules != launch.rules;
        if start_changed || effort_dropped || !session.is_alive() {
            return None;
        }
        let Launch { model, effort, mode, .. } = launch.clone();
        session.follow(&Picked { model, effort, mode }).await.ok()?;
        session.kept.limit(launch.limits);
        pace::track(conversation_id, &launch.pace, launch.own_cpu, &session.kept);
        // What it was started with stays as it is, so that the next message can still tell.
        let Launch { own_tools, rules, .. } = session.launch.clone();
        session.launch = Launch { own_tools, rules, ..launch.clone() };
        Some(session)
    }

    async fn start(&self, launch: Launch, request: &TurnRequest, resume: Option<&Resume>) -> Result<Session, String> {
        let TurnRequest { conversation_id, schedules, .. } = request;
        let mut session = start_chat(launch, conversation_id, resume).await?;
        self.kept.lock().unwrap().insert(conversation_id.into(), Arc::downgrade(&session.kept));
        if let Some(outside) = self.outside.get() {
            session.links = outside.link.clone();
            session.beside = outside.background.clone();
            session.tools = outside.tools.clone();
        }
        if resume.is_some() && !schedules.is_empty() {
            session.background.schedules = schedules.to_vec();
            (session.beside)(conversation_id, session.background.clone());
        }
        Ok(session)
    }

    async fn keep(self: &Arc<Self>, session: Session) {
        session.note_down(None, false, true);
        let number = self.counter.fetch_add(1, Ordering::Relaxed);
        let (hand_over, wanted) = oneshot::channel();
        let entry = Idle { number, since: Instant::now(), needed: session.is_needed(), hand_over };
        let mut idle = self.idle.lock().await;
        idle.insert(session.id.clone(), entry);
        for (needed, limit) in [(false, MAX_IDLE), (true, MAX_NEEDED)] {
            let group = || idle.iter().filter(|(_, entry)| entry.needed == needed);
            if group().count() > limit {
                let oldest = group().min_by_key(|(_, entry)| entry.since).map(|(id, _)| id.clone());
                // The listening task sees its entry go, and ends the process.
                oldest.map(|id| idle.remove(&id));
            }
        }
        drop(idle);
        tokio::spawn(self.clone().listen(number, session, wanted));
    }

    /// Changes the entry of a session that is being listened to, unless it has been replaced.
    async fn update(&self, id: &str, number: u64, needed: Option<bool>) {
        let mut idle = self.idle.lock().await;
        let Some(entry) = idle.get_mut(id).filter(|entry| entry.number == number) else { return };
        match needed {
            Some(needed) => (entry.needed, entry.since) = (needed, Instant::now()),
            None => drop(idle.remove(id)),
        }
    }

    async fn listen(self: Arc<Self>, number: u64, mut session: Session, mut wanted: oneshot::Receiver<oneshot::Sender<Session>>) {
        let id = session.id.clone();
        let mut since = Instant::now();
        loop {
            let needed = session.is_needed();
            let line = tokio::select! {
                biased;
                taker = &mut wanted => {
                    if let Ok(taker) = taker {
                        let _ = taker.send(session);
                    }
                    return;
                }
                line = session.output.recv() => line,
                _ = sleep_until(since + IDLE_LIMIT), if !needed => None,
            };
            let Some(line) = line else { break };
            let message = parse(&line);
            if message["subtype"] != "init" {
                let before = session.background.clone();
                session.notice(&message, line.at);
                if session.background != before {
                    session.note_down(None, false, true);
                }
                if session.is_needed() != needed {
                    since = Instant::now();
                    self.update(&id, number, Some(!needed)).await;
                }
                continue;
            }
            let (held, text) = session.opening(line).await;
            let turn = self.outside.get().and_then(|outside| (outside.turn)(&id, text));
            let Some((events, mut control)) = turn else {
                held.iter().for_each(|line| session.notice(&parse(line), line.at));
                continue;
            };
            session.note_down(Some(&control.turn), false, false);
            let ended = drive(&mut session, held, false, false, &events, &mut control).await;
            let reusable = matches!(ended, Ok(Ended { reusable: true, .. }));
            // The host may start the next turn as soon as it hears that this one is over.
            self.update(&id, number, reusable.then_some(session.is_needed())).await;
            since = Instant::now();
            let last = match ended {
                Ok(Ended { summary, .. }) => ProviderEvent::Done { summary },
                Err(message) => ProviderEvent::Failed { message },
            };
            if !reusable {
                drop(session);
                return events(last);
            }
            session.note_down(None, false, true);
            events(last);
        }
        self.update(&id, number, None).await;
    }

    /// Follows a turn that went on without the app, from its start.
    async fn follow_again(self: Arc<Self>, mut session: Session, begun: bool, events: EventSink, mut control: TurnControl) {
        let id = session.id.clone();
        let ended = drive(&mut session, VecDeque::new(), begun, true, &events, &mut control).await;
        self.busy.lock().unwrap().remove(&id);
        let last = match ended {
            Ok(Ended { summary, reusable }) => {
                if reusable {
                    self.keep(session).await;
                } else {
                    drop(session);
                }
                ProviderEvent::Done { summary }
            }
            Err(message) => {
                drop(session);
                ProviderEvent::Failed { message }
            }
        };
        events(last);
    }

    /// Whether a chat belongs in the Claude app: its own choice first, then the setting.
    fn is_shared(&self, id: &str, settings: &Settings) -> bool {
        self.sharing.lock().unwrap().get(id).copied().unwrap_or(settings.remote_control)
    }

    async fn turn(
        self: &Arc<Self>,
        launch: Launch,
        request: &TurnRequest,
        resume: Option<&Resume>,
        shared: bool,
        events: &EventSink,
        control: &mut TurnControl,
    ) -> Result<TurnSummary, String> {
        let idle = self.take_idle(&request.conversation_id, &launch).await;
        let fresh = idle.is_none();
        let mut session = match idle {
            Some(session) => session,
            None => self.start(launch, request, resume).await?,
        };
        session.share(shared.then_some(&request.title)).await?;
        let prompt = match resume {
            Some(_) => request.prompt.clone(),
            None => prompt_with_history(&request.prompt, &request.history),
        };
        let instructions = Some(session.launch.instructions.clone());
        let note = instructions.as_deref().filter(|_| session.told != instructions).map(pace::note);
        let brief = match resume {
            Some(_) => request.news.clone(),
            None => request.setup.as_ref().and_then(|setup| setup.brief(&request.prompt, request.mode == BYPASS)),
        };
        session.told = instructions;
        session.note_down(Some(&control.turn), fresh, true);
        session
            .send(json!({
                "type": "user",
                "message": { "role": "user", "content": message_content([note, brief], prompt, &request.images) },
                "parent_tool_use_id": null
            }))
            .await?;
        let Ended { summary, reusable } = drive(&mut session, VecDeque::new(), fresh, false, events, control).await?;
        if reusable {
            self.keep(session).await;
        }
        Ok(summary)
    }
}

/// Follows one turn to its end. `held` is output that was read before it could be shown. A
/// reused process can still deliver the end of an earlier turn, so unless `begun`, only a
/// result that follows this turn's "init" counts. `again` is for a turn that was under way before
/// the app started: all of it comes once more, except for the fragments of messages.
async fn drive(
    session: &mut Session,
    mut held: VecDeque<Line>,
    mut begun: bool,
    again: bool,
    events: &EventSink,
    control: &mut TurnControl,
) -> Result<Ended, String> {
    let mut translator = Translator { midway: again, ..Default::default() };
    let mut stderr = String::new();
    let started_at = control.turn.started_at;
    let mut output_tokens = 0;
    let mut give_up_at: Option<Instant> = None;
    // Messages sent in between that Claude has not read yet, and how long to wait for that.
    let mut unheard: HashSet<String> = HashSet::new();
    let mut settle_at: Option<Instant> = None;
    // Whether what this turn is about has yet to be read. Until then Claude may be busy with something else.
    let mut unread = false;
    // Helpers sent out in auto mode can only hand in their report in auto mode. So when the owner wants
    // nothing asked any more, Claude is told once they are back, and until then whatever it asks gets a yes.
    let mut bypass_later = false;
    // Claude counts for as long as its process runs.
    let spent_before = session.spent;
    let mut cost = None;
    let summary = |stopped, output_tokens, cost| TurnSummary {
        stopped,
        duration_ms: Some((now_ms() - started_at).max(0) as u64),
        output_tokens: Some(output_tokens),
        cost,
        share: None,
    };
    loop {
        let line = match held.pop_front() {
            Some(line) => Some(line),
            None => tokio::select! {
                line = session.output.recv() => line,
                Some(reply) = control.replies.recv() => {
                    if let Some(response) = translator.permission_response(&reply) {
                        session.send(response).await?;
                    }
                    continue;
                }
                Some(Note { id, text, images }) = control.notes.recv() => {
                    let content = message_content([id.as_ref().map(|_| CUT_IN.into()), None], text, &images);
                    let said = json!({ "role": "user", "content": content });
                    let mut message = json!({ "type": "user", "message": said, "parent_tool_use_id": null });
                    if let Some(id) = id {
                        message["uuid"] = json!(id);
                        // Claude drops the step it is on, or the sentence, and reads this at once.
                        message["priority"] = json!("now");
                        unheard.insert(id);
                    }
                    session.send(message).await?;
                    continue;
                }
                Some(mut picked) = control.changes.recv() => {
                    let waived = if picked.mode == BYPASS { translator.waive(false) } else { vec![] };
                    bypass_later = picked.mode == BYPASS && session.launch.mode == AUTO && !translator.helpers.is_empty();
                    if bypass_later {
                        picked.mode = AUTO.into();
                    }
                    session.follow(&picked).await?;
                    for response in waived {
                        session.send(response).await?;
                    }
                    continue;
                }
                _ = sleep(CAUGHT_UP), if session.unanswered.is_some() => {
                    session.unanswered.take().into_iter().flatten().for_each(|(_, call)| session.serve(&call));
                    if session.launch.mode == BYPASS {
                        for response in translator.waive(true) {
                            session.send(response).await?;
                        }
                    }
                    continue;
                }
                _ = sleep_until(settle_at.unwrap_or_else(Instant::now)), if settle_at.is_some() => {
                    return Ok(Ended { summary: summary(false, output_tokens, cost), reusable: false });
                }
                _ = control.cancel.cancelled(), if give_up_at.is_none() => {
                    give_up_at = Some(Instant::now() + STOP_GRACE);
                    if session.control("stop", json!({ "subtype": "interrupt" })).await.is_err() {
                        return Ok(Ended::stopped());
                    }
                    continue;
                }
                _ = sleep_until(give_up_at.unwrap_or_else(Instant::now)), if give_up_at.is_some() => {
                    return Ok(Ended::stopped());
                }
            },
        };
        let stopping = give_up_at.is_some();
        let Some(line) = line else {
            if stopping {
                return Ok(Ended::stopped());
            }
            return Err(match stderr.trim() {
                "" => "Claude closed before finishing its reply.".to_string(),
                text => text.to_string(),
            });
        };
        if line.from == Source::In {
            let said: Value = serde_json::from_str(&line.text).unwrap_or_default();
            match said["type"].as_str().unwrap_or_default() {
                "control_response" => {
                    let id = said["response"]["request_id"].as_str().unwrap_or_default();
                    translator.pending.remove(id);
                    if let Some(calls) = &mut session.unanswered {
                        calls.remove(id);
                    }
                    events(ProviderEvent::PermissionClosed { id: id.into() });
                }
                "control_request" if said["request"]["subtype"] == "interrupt" => {
                    give_up_at.get_or_insert_with(|| Instant::now() + STOP_GRACE);
                }
                "control_request" => session.echo(&said["request"]),
                "user" => match said["uuid"].as_str() {
                    None => unread = true,
                    Some(id) if again => _ = unheard.insert(id.into()),
                    Some(_) => {}
                },
                _ => {}
            }
            continue;
        }
        let stream = if line.from == Source::Out { "stdout" } else { "stderr" };
        events(ProviderEvent::Raw { stream, line: line.text.clone() });
        if line.from == Source::Err {
            stderr.push_str(&line.text);
            stderr.push('\n');
            continue;
        }
        translator.now = line.at;
        let message = parse(&line);
        session.notice(&message, line.at);
        if message["subtype"] == "init" {
            begun = true;
            settle_at = None;
        }
        if message["type"] == "user" && let Some(id) = message["uuid"].as_str().filter(|id| unheard.remove(*id)) {
            let said = message["message"]["content"].as_array().into_iter().flatten();
            let own = said.filter_map(|block| block["text"].as_str()).filter(|text| *text != CUT_IN);
            let text = own.collect::<Vec<_>>().join("\n\n");
            events(ProviderEvent::Heard { id: id.into(), text });
        }
        let about_job = message["origin"]["kind"] == "task-notification";
        unread &= message["isReplay"] != true || about_job;
        // Claude took in first how a background job ended. The answer to this turn comes after that.
        if message["type"] == "result" && about_job && unread && !stopping {
            continue;
        }
        let answer = &message["response"];
        if answer["request_id"] == "mode" && answer["subtype"] == "error" {
            session.launch.mode = session.mode_before.clone();
            events(ProviderEvent::ModeChanged { mode: session.mode_before.clone() });
        }
        if message["type"] == "result" && begun {
            output_tokens += message["usage"]["output_tokens"].as_u64().unwrap_or(0);
            session.spent = message["total_cost_usd"].as_f64().or(session.spent);
            cost = session.spent.zip(spent_before).map(|(now, before)| (now - before).max(0.0));
            if !stopping && let Some(error) = result_error(&message) {
                return Err(error);
            }
            let helpers = translator.helpers.len();
            // Sub-agents outlive the turn that sent them. Claude picks up again when they
            // report back, so the reply is only finished once none are left.
            let queued = message["queued_turn_count"].as_u64() > Some(0);
            if !stopping && (helpers > 0 || queued || !unheard.is_empty()) {
                let text = (helpers > 0).then(|| "Waiting for helpers".into());
                events(ProviderEvent::Status { text });
                // Sent just as Claude finished: it reads that as the start of another turn.
                settle_at = (helpers == 0 && !queued).then(|| Instant::now() + HEARD_LIMIT);
                continue;
            }
            return Ok(Ended {
                summary: summary(stopping, output_tokens, cost),
                reusable: helpers == 0 && unheard.is_empty(),
            });
        }
        let asked = message["request"]["subtype"].as_str().unwrap_or_default();
        if message["type"] == "control_request" && !["can_use_tool", "mcp_message"].contains(&asked) {
            let id = message["request_id"].as_str().unwrap_or_default();
            session.send(control_response("error", id, "error", json!("Not supported"))).await?;
        }
        let mut news = translator.translate(&message);
        // On bypass Claude still asks where a rule says so, such as "Ask" in the chat's setup, which bypass goes before.
        // What was asked before the app started may have its answer already, and waits until that is known.
        let bypass = session.launch.mode == BYPASS && session.unanswered.is_none();
        if bypass_later || bypass {
            let waived = translator.waive(!bypass_later);
            news.retain(|event| match event {
                ProviderEvent::PermissionRequest { .. } => waived.is_empty(),
                ProviderEvent::ModeChanged { .. } => !bypass_later,
                _ => true,
            });
            for response in waived {
                session.send(response).await?;
            }
        }
        for event in news {
            if let ProviderEvent::ModeChanged { mode } = &event {
                session.launch.mode = mode.clone();
            }
            events(event);
        }
        if bypass_later && translator.helpers.is_empty() {
            bypass_later = false;
            let Launch { model, effort, .. } = session.launch.clone();
            session.follow(&Picked { model, effort, mode: BYPASS.into() }).await?;
        }
    }
}

/// `servers` are the tool servers Claude would load in this folder; only a chat limited to some needs them.
fn launch(settings: &Settings, request: &TurnRequest, servers: &[String]) -> Result<Launch, String> {
    if !request.cwd.is_dir() {
        return Err(format!("The folder {} no longer exists.", request.cwd.display()));
    }
    let setup = request.setup.as_ref();
    let own_cpu = setup.and_then(|setup| setup.cpu);
    Ok(Launch {
        exe: find_claude(settings).ok_or(NOT_FOUND)?,
        cwd: request.cwd.clone(),
        sign_in: accounts::folder(&request.account),
        model: request.model.clone(),
        effort: request.effort.clone(),
        mode: request.mode.clone(),
        pace: request.pace.clone(),
        limits: pace::limits(settings, &request.pace, own_cpu),
        own_cpu,
        instructions: pace::instructions(settings, &request.pace, request.mode == BYPASS),
        rules: [
            setup::flags(setup, servers),
            vec!["--add-dir".into(), request.pasted.to_string_lossy().into_owned()],
            more_tools(&claude_extensions::servers(), setup.and_then(|setup| setup.tools.as_ref())),
        ]
        .concat(),
        own_tools: true,
    })
}

/// The models Claude Code lists, with any it is too old to know after the default.
fn models(listed: &Value) -> Vec<Model> {
    let texts = |list: &Value| list.as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect();
    let mut models: Vec<Model> = listed
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|model| {
            let id = model["value"].as_str()?;
            let description = model["description"].as_str().unwrap_or_default();
            Some(Model {
                choice: Choice::new(id, model["displayName"].as_str()?, description),
                full: model["resolvedModel"].as_str().unwrap_or(id).into(),
                efforts: texts(&model["supportedEffortLevels"]),
                older: model["overflow"] == true,
            })
        })
        .collect();
    let unknown = NEWER.iter().filter(|(id, ..)| models.iter().all(|m| m.choice.id != *id && m.full != *id));
    let newer: Vec<Model> = unknown
        .map(|(id, name, description)| Model {
            choice: Choice::new(id, name, description),
            full: id.to_string(),
            efforts: EFFORTS.map(String::from).into(),
            older: false,
        })
        .collect();
    let after_default = models.iter().take_while(|m| m.choice.id == "default").count();
    models.splice(after_default..after_default, newer);
    models
}

impl ClaudeCliProvider {
    async fn servers(&self, settings: &Settings, request: &TurnRequest) -> Result<Vec<String>, String> {
        if request.setup.as_ref().is_none_or(|setup| setup.tools.is_none()) {
            return Ok(vec![]);
        }
        if let Some(known) = self.0.servers.lock().unwrap().get(&(request.cwd.clone(), request.account.clone())) {
            return Ok(known.clone());
        }
        let settings = Settings { account: request.account.clone(), ..settings.clone() };
        Ok(self.catalog(&settings, &request.cwd).await?.tools.into_iter().map(|tool| tool.id).collect())
    }
}

#[async_trait]
impl Provider for ClaudeCliProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: "claude-cli",
            name: "Claude Code",
            available: true,
            cloud: false,
            modes: vec![
                Choice::new("manual", "Ask permissions", "Asks before edits and commands"),
                Choice::new("acceptEdits", "Auto accept edits", "Edits files freely, asks before commands"),
                Choice::new("plan", "Plan mode", "Reads and plans, changes nothing"),
                Choice::new("auto", "Auto", "A safety check approves routine actions"),
                Choice::new(BYPASS, "Bypass permissions", "Never asks. Anything Claude tries will run"),
            ],
        }
    }

    async fn status(&self, settings: &Settings) -> ProviderStatus {
        let Some(exe) = find_claude(settings) else {
            return ProviderStatus { message: Some(NOT_FOUND.into()), ..Default::default() };
        };
        let path = Some(exe.display().to_string());
        let output = command(&exe).arg("--version").output();
        match timeout(Duration::from_secs(15), output).await {
            Ok(Ok(output)) if output.status.success() => ProviderStatus {
                ready: true,
                version: Some(String::from_utf8_lossy(&output.stdout).trim().to_string()),
                path,
                message: None,
            },
            _ => ProviderStatus {
                message: Some(format!("{} did not run. Check its location in Settings.", exe.display())),
                path,
                ..Default::default()
            },
        }
    }

    async fn catalog(&self, settings: &Settings, cwd: &Path) -> Result<Catalog, String> {
        let launch = Launch {
            exe: find_claude(settings).ok_or(NOT_FOUND)?,
            cwd: cwd.to_path_buf(),
            sign_in: accounts::folder(&settings.account),
            model: String::new(),
            effort: String::new(),
            mode: String::new(),
            pace: String::new(),
            limits: pace::limits(settings, &settings.pace, None),
            own_cpu: None,
            instructions: String::new(),
            rules: vec![],
            own_tools: false,
        };
        let from_app = claude_extensions::servers();
        let more = more_tools(&from_app, None);
        let mut quick = vec!["--no-session-persistence", "--settings", r#"{"disableAllHooks":true}"#];
        quick.extend(more.iter().map(String::as_str));
        let mut session = start(launch, &quick).await?;
        let answer = session.ask("catalog", json!({ "subtype": "initialize" })).await;
        let answer = answer.ok_or("Claude did not list its models and commands.")?;
        sleep(CONNECTORS_DELAY).await;
        let servers = session.ask("servers", json!({ "subtype": "mcp_status" })).await;
        let servers = servers.ok_or("Claude did not list its tools.")?;
        let tools: Vec<Choice> = servers["mcpServers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|server| server["status"] != "disabled")
            .filter_map(|server| {
                let id = server["name"].as_str()?;
                let origin = match server["scope"].as_str().unwrap_or_default() {
                    "project" => "From this folder",
                    "claudeai" => "From your claude.ai account",
                    _ if id == CHROME => "Works in your own Chrome",
                    _ if from_app.contains_key(id) => "From the Claude app",
                    _ => "",
                };
                Some(Choice::new(id, id, origin))
            })
            .collect();
        let names = tools.iter().map(|tool| tool.id.clone()).collect();
        self.0.servers.lock().unwrap().insert((cwd.to_path_buf(), settings.account.clone()), names);
        let choices = |list: &str, id: &str, name: &str| -> Vec<Choice> {
            let items = answer[list].as_array().into_iter().flatten();
            items
                .filter_map(|item| {
                    let description = item["description"].as_str().unwrap_or_default();
                    Some(Choice::new(item[id].as_str()?, item[name].as_str()?, description))
                })
                .filter(|choice| !choice.id.starts_with("__"))
                .collect()
        };
        Ok(Catalog {
            models: models(&answer["models"]),
            commands: choices("commands", "name", "name"),
            tools,
        })
    }

    async fn run_turn(
        &self,
        settings: &Settings,
        request: TurnRequest,
        events: EventSink,
        mut control: TurnControl,
    ) -> Result<TurnSummary, String> {
        let sessions = &self.0;
        let id = &request.conversation_id;
        let shared = sessions.is_shared(id, settings);
        let resume = request.resume.as_ref();
        sessions.busy.lock().unwrap().insert(id.clone());
        let work = async {
            let launch = launch(settings, &request, &self.servers(settings, &request).await?)?;
            let result = sessions.turn(launch.clone(), &request, resume, shared, &events, &mut control).await;
            match result {
                // The CLI deletes old transcripts after a while, and forgets what it has summarized; carry on
                // from our own copy.
                Err(error) if resume.is_some() && GONE.iter().any(|gone| error.contains(gone)) => {
                    sessions.turn(launch, &request, None, shared, &events, &mut control).await
                }
                result => result,
            }
        };
        let result = work.await;
        sessions.busy.lock().unwrap().remove(id);
        result
    }

    async fn stop_job(&self, conversation_id: &str, job: &str) -> Result<(), String> {
        let kept = self.0.kept.lock().unwrap().get(conversation_id).and_then(Weak::upgrade);
        let request = json!({ "subtype": "stop_task", "task_id": job });
        let message = json!({ "type": "control_request", "request_id": "stop-job", "request": request });
        kept.ok_or("That has ended already.")?.say(message.to_string())
    }

    async fn restore_files(&self, settings: &Settings, request: &TurnRequest, prompt: &str) -> Result<(), String> {
        let Some(Resume::Own(session) | Resume::Copy(session)) = &request.resume else { return Err(NO_COPIES.into()) };
        let mut command = command(&find_claude(settings).ok_or(NOT_FOUND)?);
        let work = command.current_dir(&request.cwd).stdin(Stdio::null()).args(["--print", "--resume", session, "--rewind-files", prompt]).output();
        let output = timeout(Duration::from_secs(60), work).await.map_err(|_| "Putting the files back took too long.")?;
        let output = output.map_err(|e| format!("The files could not be put back: {e}"))?;
        match String::from_utf8_lossy(&output.stderr).trim() {
            _ if output.status.success() => Ok(()),
            error if error.contains("No file checkpoint") => Err(NO_COPIES.into()),
            error => Err(format!("The files could not be put back: {error}")),
        }
    }

    async fn release(&self, conversation_id: &str) {
        self.0.kept.lock().unwrap().remove(conversation_id);
        self.0.sharing.lock().unwrap().remove(conversation_id);
        self.0.idle.lock().await.remove(conversation_id);
    }

    fn on_outside(&self, host: Outside) {
        let _ = self.0.outside.set(host);
    }

    async fn reattach(&self) {
        let sessions = &self.0;
        let Some(outside) = sessions.outside.get() else { return };
        for (kept, output, about) in keeper::running().await {
            let Ok(About { chat, launch, told, shared, link, background, mut jobs, schedules, spent, turn, begun }) =
                serde_json::from_value(about)
            else {
                kept.end();
                continue;
            };
            // From a version that only counted them.
            let unknown = background.saturating_sub(jobs.len() + schedules.len());
            jobs.extend((0..unknown).map(|_| BackgroundJob {
                id: String::new(),
                kind: String::new(),
                description: "Started before ClankerGUI was updated".into(),
                started_at: now_ms(),
            }));
            let background = Background { jobs, schedules, asleep: false, account: accounts::owner(launch.sign_in.as_deref()) };
            sessions.kept.lock().unwrap().insert(chat.clone(), Arc::downgrade(&kept));
            (outside.background)(&chat, background.clone());
            pace::track(&chat, &launch.pace, launch.own_cpu, &kept);
            let links = outside.link.clone();
            let link = link.map(|url| {
                links(&chat, Some(url.clone()));
                Ok(Link { id: chat.clone(), url, report: links.clone() })
            });
            let mode_before = launch.mode.clone();
            let session = Session {
                launch,
                kept,
                output,
                told,
                id: chat.clone(),
                links,
                shared,
                link,
                background,
                beside: outside.background.clone(),
                spent,
                scheduling: HashMap::new(),
                mode_before,
                tools: outside.tools.clone(),
                unanswered: turn.is_some().then(HashMap::new),
            };
            let Some(turn) = turn else {
                sessions.keep(session).await;
                continue;
            };
            // Without its chat it ends here.
            let Some((events, control)) = (outside.resume)(&chat, &turn) else { continue };
            sessions.busy.lock().unwrap().insert(chat);
            tokio::spawn(sessions.clone().follow_again(session, begun, events, control));
        }
    }

    async fn set_remote_control(
        &self,
        settings: &Settings,
        request: &TurnRequest,
        enabled: Option<bool>,
    ) -> Result<Option<String>, String> {
        let sessions = &self.0;
        let id = &request.conversation_id;
        match enabled {
            Some(enabled) => sessions.sharing.lock().unwrap().insert(id.clone(), enabled),
            None => sessions.sharing.lock().unwrap().remove(id),
        };
        let enabled = sessions.is_shared(id, settings);
        // A chat that is busy picks it up with its next message.
        if sessions.busy.lock().unwrap().contains(id) {
            return Ok(None);
        }
        let launch = launch(settings, request, &self.servers(settings, request).await?)?;
        let mut session = match sessions.take_idle(id, &launch).await {
            Some(session) => session,
            None if !enabled => return Ok(None),
            None => sessions.start(launch, request, request.resume.as_ref()).await?,
        };
        session.share(enabled.then_some(&request.title)).await?;
        let until = Instant::now() + REMOTE_LIMIT;
        while enabled && session.link.is_none() {
            match tokio::time::timeout_at(until, session.output.recv()).await {
                Ok(Some(line)) => session.notice(&parse(&line), line.at),
                Ok(None) => return Err("Claude closed before it could connect.".into()),
                Err(_) => break,
            }
        }
        let answer = match &session.link {
            Some(Ok(link)) => Ok(Some(link.url.clone())),
            Some(Err(message)) => Err(message.clone()),
            None if enabled => Err("Remote Control took too long to answer.".into()),
            None => Ok(None),
        };
        sessions.keep(session).await;
        answer
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A chat whose note cannot be read is ended, so every version has to understand the ones before it.
    #[test]
    fn what_older_versions_wrote_down_is_understood() {
        let limits = json!({ "cpu": 45, "memory": 60, "total_cpu": 80, "idle": false });
        let launch = json!({
            "exe": "claude.exe", "cwd": "C:/work", "model": "opus", "effort": "default", "mode": "manual", "pace": "balanced",
            "limits": limits, "own_cpu": null, "instructions": "", "rules": []
        });
        // As 0.4 and 0.5 did.
        let note = json!({
            "chat": "c", "launch": launch, "told": null, "shared": false, "link": null, "background": 2,
            "turn": { "id": "t", "started_at": 5 }, "begun": true
        });
        let about: About = serde_json::from_value(note).unwrap();
        assert_eq!((about.background, about.jobs.len(), about.spent), (2, 0, None));
    }

    #[test]
    fn jobs_and_schedules_are_followed() {
        let (mut now, mut scheduling) = (Background::default(), HashMap::new());
        let mut hear = |message: Value, at| {
            follow_background(&mut now, &mut scheduling, &message, at);
            now.clone()
        };
        let tasks = |ids: &[&str]| {
            let task = |id: &&str| json!({ "task_id": id, "task_type": "local_bash", "description": "Server", "ambient": *id == "quiet" });
            json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": ids.iter().map(task).collect::<Vec<_>>() })
        };
        assert_eq!(hear(tasks(&["a", "quiet"]), 10).jobs.len(), 1);
        let jobs = hear(tasks(&["a", "b"]), 20).jobs;
        assert_eq!((jobs[0].started_at, jobs[1].started_at, jobs[1].description.as_str()), (10, 20, "Server"));
        assert!(hear(tasks(&[]), 30).jobs.is_empty());

        let call = |id: &str, name: &str, input: Value| {
            json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "id": id, "name": name, "input": input }] } })
        };
        let answer = |id: &str, failed: bool, answer: Value| {
            let content = [json!({ "type": "tool_result", "tool_use_id": id, "is_error": failed })];
            json!({ "type": "user", "message": { "content": content }, "tool_use_result": answer })
        };
        hear(call("1", "CronCreate", json!({ "cron": "7 9 * * *", "prompt": "Oven" })), 40);
        let made = hear(answer("1", false, json!({ "id": "x", "humanSchedule": "Every day", "recurring": true, "nextFireAt": 99 })), 41);
        assert_eq!((made.schedules[0].prompt.as_str(), made.schedules[0].next_at, made.schedules[0].recurring), ("Oven", Some(99), true));
        hear(call("2", "CronCreate", json!({ "cron": "bad", "prompt": "No" })), 42);
        assert_eq!(hear(answer("2", true, json!("Error")), 43).schedules.len(), 1);
        hear(call("3", "CronList", json!({})), 44);
        let once = json!({ "id": "y", "cron": "58 23 30 12 *", "prompt": "Good night", "nextFireAt": 100 });
        let all = json!({ "jobs": [{ "id": "x", "cron": "7 9 * * *", "prompt": "Oven", "recurring": true, "nextFireAt": 99 }, once] });
        assert_eq!(hear(answer("3", false, all), 45).schedules.len(), 2);
        hear(call("4", "CronDelete", json!({ "id": "x" })), 46);
        assert_eq!(hear(answer("4", false, json!({ "id": "x" })), 47).schedules[0].id, "y");
        // It ran, or never will.
        assert!(hear(json!({ "type": "system" }), 200_000).is_empty());
    }

    #[test]
    fn turns_from_outside_show_only_what_someone_said() {
        let said = |origin: Value, content: Value| {
            let message = json!({ "type": "user", "origin": origin, "message": { "content": content } });
            outside_prompt(&message)
        };
        assert_eq!(said(json!({ "kind": "human" }), json!("fix it")).as_deref(), Some("fix it"));
        assert_eq!(said(Value::Null, json!([{ "type": "text", "text": "from the app" }])).as_deref(), Some("from the app"));
        assert_eq!(said(json!({ "kind": "peer", "body": "hello" }), json!("<wrapped>hello")).as_deref(), Some("hello"));
        assert_eq!(said(json!({ "kind": "task-notification" }), json!("build finished")), None);
        let noted = json!([{ "type": "text", "text": "<system-reminder>
Rules
</system-reminder>" }, { "type": "text", "text": "fix it" }]);
        assert_eq!(said(Value::Null, noted).as_deref(), Some("fix it"), "what the app told Claude is not shown");
    }

    #[test]
    fn half_a_message_is_left_until_it_comes_whole() {
        let start = |id: &str| json!({ "type": "stream_event", "event": { "type": "message_start", "message": { "id": id } } });
        let full = json!({ "type": "assistant", "message": { "id": "m1", "content": [{ "type": "text", "text": "Hello there" }] } });
        let mut translator = Translator { midway: true, ..Default::default() };
        let messages = [delta("text_delta", "text", "there"), full, start("m2"), delta("text_delta", "text", "Next")];
        let events = messages.iter().flat_map(|message| translator.translate(message));
        let text = events.filter_map(|event| match event {
            ProviderEvent::TextDelta { text, .. } => Some(text),
            _ => None,
        });
        assert_eq!(text.collect::<Vec<_>>(), ["Hello there", "Next"]);
    }

    fn run(messages: &[Value]) -> Vec<ProviderEvent> {
        let mut translator = Translator::default();
        messages.iter().flat_map(|m| translator.translate(m)).collect()
    }

    fn delta(kind: &str, key: &str, text: &str) -> Value {
        json!({ "type": "stream_event", "parent_tool_use_id": null, "event": {
            "type": "content_block_delta", "delta": { "type": kind, key: text } } })
    }

    #[test]
    fn streamed_text_is_not_repeated_by_the_full_message() {
        let start = json!({ "type": "stream_event", "event": {
            "type": "message_start", "message": { "id": "m1" } } });
        let block = json!({ "type": "stream_event", "event": {
            "type": "content_block_start", "content_block": { "type": "text", "text": "" } } });
        let full = |id: &str, text: &str| {
            json!({ "type": "assistant", "parent_tool_use_id": null, "message": {
                "id": id, "content": [{ "type": "text", "text": text }] } })
        };
        let events = run(&[
            start,
            block,
            delta("text_delta", "text", "Hi 🤖"),
            full("m1", "Hi 🤖"),
            full("local", "from a slash command"),
        ]);
        let text: String = events
            .iter()
            .filter_map(|e| match e {
                ProviderEvent::TextDelta { text, .. } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "Hi 🤖\n\nfrom a slash command");
    }

    #[test]
    fn created_and_edited_files_become_diffs() {
        let result = |value: Value| {
            json!({ "type": "user", "parent_tool_use_id": null, "tool_use_result": value,
                "message": { "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "ok" }] } })
        };
        let events = run(&[
            result(json!({ "type": "create", "filePath": "a.txt", "content": "hi\nyou\n", "structuredPatch": [] })),
            result(json!({ "filePath": "a.txt", "structuredPatch": [
                { "oldStart": 1, "oldLines": 2, "newStart": 1, "newLines": 2, "lines": ["-hi", "+bye", " you"] }] })),
            result(json!({ "stdout": "done" })),
        ]);
        let hunks: Vec<Option<Vec<String>>> = events
            .into_iter()
            .map(|e| match e {
                ProviderEvent::ToolResult { change, .. } => change.map(|c| c.hunks[0].lines.clone()),
                other => panic!("unexpected {other:?}"),
            })
            .collect();
        let lines = |l: &[&str]| Some(l.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(hunks, vec![lines(&["+hi", "+you"]), lines(&["-hi", "+bye", " you"]), None]);
    }

    #[test]
    fn files_that_were_handed_over_are_kept() {
        let id = "4cb9b085-02ce-49b8-8aa9-a6f9ffa792a9";
        let sent = json!({ "caption": "Here", "attachments": [
            { "path": "/tmp/x/build.7z.001", "size": 5, "file_uuid": id, "content_sha256": "ab" },
            { "path": "C:\\work\\notes.md", "size": 6, "file_uuid": "../../evil" },
            { "path": "/tmp/unfinished" },
        ] });
        let message = json!({ "type": "user", "tool_use_result": sent, "message": { "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "2 files" }] } });
        let events = run(&[message]);
        let ProviderEvent::ToolResult { files, .. } = &events[0] else { panic!("no result") };
        let seen: Vec<_> = files.iter().map(|file| (file.name.as_str(), file.id.as_deref(), file.sha256.as_deref())).collect();
        assert_eq!(seen, [("build.7z.001", Some(id), Some("ab")), ("notes.md", None, None)]);
    }

    #[test]
    fn remembered_permissions_stay_in_this_session() {
        let mut translator = Translator::default();
        let request = json!({ "type": "control_request", "request_id": "r1", "request": {
            "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": "npm test" },
            "permission_suggestions": [{ "type": "addRules", "behavior": "allow", "destination": "localSettings",
                "rules": [{ "toolName": "Bash", "ruleContent": "npm test" }] }] } });
        let events = translator.translate(&request);
        assert!(matches!(&events[0], ProviderEvent::PermissionRequest { always_label: Some(l), .. }
            if l == "Always allow Bash(npm test) in this chat"));
        let reply = PermissionReply { request_id: "r1".into(), decision: Decision::Always, message: None, answers: BTreeMap::new() };
        let response = translator.permission_response(&reply).unwrap();
        let inner = &response["response"]["response"];
        assert_eq!(inner["updatedInput"]["command"], "npm test");
        assert_eq!(inner["updatedPermissions"][0]["destination"], "session");
        assert!(translator.permission_response(&reply).is_none());
    }

    #[test]
    fn bypass_goes_before_rules_that_ask_and_not_before_claude_codes_own_checks() {
        let mut translator = Translator::default();
        for (id, why) in [("push", "rule"), ("settings", "safetyCheck")] {
            translator.translate(&json!({ "type": "control_request", "request_id": id, "request": {
                "subtype": "can_use_tool", "tool_name": "Bash", "input": { "command": id }, "decision_reason_type": why } }));
        }
        let yes = |waived: Vec<Value>| waived.iter().map(|one| one["response"]["request_id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(yes(translator.waive(true)), ["push"]);
        assert_eq!(yes(translator.waive(false)), ["settings"]);
    }

    #[test]
    fn questions_go_back_with_what_was_answered() {
        let questions = json!([{ "question": "Which boat?", "options": [{ "label": "Red" }] }, { "question": "How big?", "options": [] }]);
        let answered = |decision, answers: &[(&str, &str)], message: Option<&str>| {
            let mut translator = Translator::default();
            translator.translate(&json!({ "type": "control_request", "request_id": "q", "request": {
                "subtype": "can_use_tool", "tool_name": "AskUserQuestion", "input": { "questions": questions } } }));
            // Nobody has to say yes any more, but somebody still has to answer.
            assert!(translator.waive(false).is_empty());
            let answers = answers.iter().map(|(question, answer)| (question.to_string(), answer.to_string())).collect();
            let reply = PermissionReply { request_id: "q".into(), decision, message: message.map(String::from), answers };
            translator.permission_response(&reply).unwrap()["response"]["response"].clone()
        };
        let some = answered(Decision::Allow, &[("How big?", "Small, but fast"), ("Was this asked?", "No")], None);
        assert_eq!(some["updatedInput"], json!({ "questions": questions, "answers": { "How big?": "Small, but fast" } }));
        let none = answered(Decision::Allow, &[], None);
        assert_eq!(none["updatedInput"], json!({ "questions": questions, "answers": {}, "response": NO_ANSWER }));
        assert_eq!(answered(Decision::Deny, &[], Some("I'm asleep")), json!({ "behavior": "deny", "message": "I'm asleep" }));

        let result = json!({ "questions": questions, "answers": { "Which boat?": "Red" } });
        let message = json!({ "type": "user", "tool_use_result": result, "message": { "content": [{ "type": "tool_result", "tool_use_id": "t", "content": "The user answered" }] } });
        let events = run(&[message]);
        assert!(matches!(&events[0], ProviderEvent::ToolCall { id, input: Some(input), .. } if id == "t" && *input == result));
        assert!(matches!(&events[1], ProviderEvent::ToolResult { id, is_error: false, .. } if id == "t"));
    }

    #[test]
    fn helpers_are_followed_from_start_to_report() {
        let mut translator = Translator::default();
        let started = json!({ "type": "system", "subtype": "task_started", "task_id": "k", "tool_use_id": "t",
            "description": "Find it", "subagent_type": "Explore", "task_type": "local_agent" });
        let shell = json!({ "type": "system", "subtype": "task_started", "task_id": "sh", "tool_use_id": "b",
            "description": "npm run dev", "task_type": "local_bash" });
        assert_eq!(translator.translate(&started).len(), 1);
        assert!(translator.translate(&shell).is_empty());
        assert_eq!(translator.helpers.len(), 1);

        let said = json!({ "type": "assistant", "parent_tool_use_id": "t", "message": {
            "id": "x", "content": [{ "type": "text", "text": "Looking" }] } });
        let parent_id = Some("t".to_string());
        assert_eq!(translator.translate(&said), vec![ProviderEvent::TextDelta { text: "\n\nLooking".into(), parent_id }]);

        let done = json!({ "type": "system", "subtype": "task_notification", "task_id": "k", "tool_use_id": "t",
            "status": "completed", "summary": "Found it" });
        assert!(matches!(&translator.translate(&done)[..], [ProviderEvent::HelperFinished { id, outcome, report, .. }]
            if id == "t" && outcome == "completed" && report == "Found it"));
        assert!(translator.helpers.is_empty());
    }

    #[test]
    fn long_output_is_clipped_on_a_character_boundary() {
        let clipped = clip("é".repeat(MAX_OUTPUT + 5));
        assert!(clipped.starts_with('é') && clipped.ends_with("shortened"));
    }
}
