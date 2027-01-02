mod lanes;

use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    fs,
    future::Future,
    iter, mem,
    path::{Path, PathBuf},
    pin::pin,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tauri::ipc::Channel;
use tokio::{
    select,
    sync::mpsc::{Sender, UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::{Instant, interval, sleep},
};
use tokio_util::sync::{CancellationToken, DropGuard};

use crate::{
    accounts::{self, Account, AccountStatus, OWN},
    conversation::{apply_to, has_attachment, has_sent, is_image, message_text, sent_files, title},
    images, job,
    media::{self, Lookup, Media, Shelf},
    overnight::UsageWindow,
    pace,
    providers::{
        Background, Catalog, CloudChange, CloudChat, CloudStatus, Decision, EventSink, HistoryMessage, Note, Outside, PermissionReply, Picked, ProviderEvent, ProviderInfo,
        Provider, ProviderRegistry, ProviderStatus, Resume, SentFile, Turn, TurnControl, TurnRequest, TurnSummary,
        claude_cli,
        claude_past::{self, Past},
    },
    setup::{CHANGED, Can, ChatSetup, Leave, usual},
    store::{Arrangement, Conversation, ConversationMeta, Device, Origin, Settings, Store},
    util::{downloads, now_ms, random, uuid},
};

const FLUSH_EVERY: Duration = Duration::from_millis(33);
const SAVE_EVERY: Duration = Duration::from_secs(2);
const MAX_PREVIEWS: usize = 8;
/// How many chats go into the Claude app by themselves, and how fresh they must be.
const MAX_SHARED: usize = 5;
const RECENT: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_REASON: usize = 4000;
/// How long before the start of a new version a reply can have been cut off by the update.
const CUT_LIMIT: i64 = 15 * 60 * 1000;
const CARRY_ON: &str = "ClankerGUI was updated, which cut you off in the middle of your work. Carry on from where you were. \
    Commands and servers you had running in the background have ended, so start the ones you still need again.";
/// Replies that can still gain media: the one being written, and those a message was sent into.
const LATEST: usize = 3;
const MAX_ICON: usize = 20;
const MAX_FOLDERS: usize = 200;
const MAX_FOLDER_NAME: usize = 60;
/// How often to look for news from the cloud: while a chat over there is at work, and otherwise.
const LOOK_SOON: Duration = Duration::from_secs(30);
const LOOK_AGAIN: Duration = Duration::from_secs(5 * 60);
/// Someone who comes back to the app sees news no older than this.
pub const FRESH: Duration = Duration::from_secs(5);
/// A chat in the cloud is not read again within this time.
const JUST_READ: Duration = Duration::from_secs(3);
const BYPASS: &str = "bypassPermissions";
const ARCHIVED: &str = "This chat is archived. Unarchive it first.";
/// How long a reply may take to stop before the chat can be taken back.
const STOP_LIMIT: Duration = Duration::from_secs(15);

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct Draft {
    pub text: String,
    pub attachments: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<By>,
}

/// The chat that wrote a message, when it was not a person.
#[derive(Serialize, Deserialize, Clone)]
pub struct By {
    pub chat: String,
    /// It wants to be told how the reply ends.
    pub report: bool,
}

#[derive(Deserialize, Clone)]
pub struct ChatOptions {
    pub provider: String,
    pub model: String,
    #[serde(default = "usual")]
    pub effort: String,
    pub mode: String,
    pub pace: String,
    pub setup: Option<ChatSetup>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    /// For a lane, the chat it works beside. Only counts as the chat is made.
    #[serde(default)]
    pub parent: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendRequest {
    pub conversation_id: String,
    pub draft: Draft,
    pub options: ChatOptions,
}

#[derive(Serialize, Clone)]
pub struct QueuedMessage {
    id: String,
    #[serde(flatten)]
    draft: Draft,
    #[serde(skip)]
    client: Client,
    /// On its way into the reply being written.
    sending: bool,
}

/// What the app leaves for its next start.
#[derive(Serialize, Deserialize, Default)]
struct Closing {
    version: String,
    queues: HashMap<String, Vec<Left>>,
}

/// A queued message, with who wrote it.
#[derive(Serialize, Deserialize)]
struct Left {
    id: String,
    draft: Draft,
    client: String,
    sending: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RunState {
    started_at: i64,
    status: Option<String>,
    permissions: Vec<Value>,
}

/// Where files from the cloud go.
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum SaveIn {
    Downloads,
    /// With the chat's own pictures, to be shown in it, and to go when it goes.
    Chat,
}

/// Which media of a chat to look for.
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Which {
    /// What its replies show.
    Shown,
    /// The same, but only the last few replies.
    Latest,
    /// Everything its messages hold, however much that is.
    All,
}

#[derive(Serialize)]
pub struct FetchedConversation {
    #[serde(flatten)]
    pub chat: Conversation,
    seq: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    client: String,
    remote: bool,
    settings: Settings,
    providers: Vec<ProviderInfo>,
    chats: Vec<ConversationMeta>,
    arrangement: Arrangement,
    runs: HashMap<String, RunState>,
    queues: HashMap<String, Vec<QueuedMessage>>,
    overnight: Option<Value>,
    /// By account.
    usage: HashMap<String, Vec<UsageWindow>>,
    remote_links: HashMap<String, String>,
    background: HashMap<String, Background>,
    /// How chats in the cloud stood when that was last heard.
    cloud: HashMap<String, CloudChat>,
    /// Of the app, so that a page from before an update can tell that it is old.
    version: String,
    /// How much memory the PC has, in bytes.
    total_memory: u64,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerEvent {
    Chat { meta: ConversationMeta },
    ChatDeleted { id: String },
    /// `user` is None when nobody sent anything, such as when a background task finishes.
    TurnStarted { meta: ConversationMeta, user: Option<Value>, reply: Value, run: RunState },
    TurnEvents { id: String, seq: u64, events: Vec<ProviderEvent> },
    TurnEnded { meta: ConversationMeta, reply: Value },
    Queue { id: String, items: Vec<QueuedMessage> },
    QueueReturned { id: String, client: String, draft: Draft },
    Settings { settings: Settings },
    Arrangement { arrangement: Arrangement },
    Overnight { state: Option<Value> },
    Usage { account: String, usage: Vec<UsageWindow> },
    Report { report: Value },
    RemoteLink { id: String, url: Option<String> },
    Background { id: String, background: Background },
    Cloud { id: String, chat: CloudChat },
}

/// Who is asking. Phones are held to the limits in docs/remote.md.
#[derive(Clone, PartialEq)]
pub enum Client {
    /// The app itself. Queued messages from it are dropped rather than returned.
    Host,
    Desktop,
    Phone(String),
}

impl From<String> for Client {
    fn from(id: String) -> Self {
        match id.as_str() {
            "host" => Client::Host,
            "desktop" => Client::Desktop,
            _ => Client::Phone(id),
        }
    }
}

impl Client {
    fn id(&self) -> &str {
        match self {
            Client::Host => "host",
            Client::Desktop => "desktop",
            Client::Phone(device) => device,
        }
    }
}

enum Link {
    Host(UnboundedSender<ServerEvent>),
    Desktop(Channel<ServerEvent>),
    /// Dropping the guard closes the phone's socket. `alerts` marks the phone app's background
    /// connection, which shows notifications but no chats.
    Phone { messages: Sender<String>, alerts: bool, _open: DropGuard },
}

impl Link {
    /// False once the other end is gone, or too far behind to catch up.
    fn send(&self, event: &ServerEvent) -> bool {
        match self {
            Link::Host(events) => events.send(event.clone()).is_ok(),
            Link::Desktop(events) => {
                let _ = events.send(event.clone());
                true
            }
            Link::Phone { messages, alerts, .. } => {
                let mut event = event.clone();
                match &mut event {
                    ServerEvent::TurnEvents { events, .. } => {
                        events.retain(|e| match e {
                            ProviderEvent::PermissionRequest { .. } | ProviderEvent::PermissionClosed { .. } => true,
                            // Would be most of the traffic, and is only of use at the PC.
                            ProviderEvent::Raw { .. } => false,
                            _ => !alerts,
                        });
                        if events.is_empty() {
                            return true;
                        }
                    }
                    ServerEvent::QueueReturned { .. }
                    | ServerEvent::Settings { .. }
                    | ServerEvent::Arrangement { .. }
                    | ServerEvent::Overnight { .. }
                    | ServerEvent::Usage { .. }
                    | ServerEvent::Background { .. }
                    | ServerEvent::Cloud { .. }
                    | ServerEvent::Report { .. }
                    | ServerEvent::RemoteLink { .. }
                        if *alerts =>
                    {
                        return true;
                    }
                    _ => {}
                }
                messages.try_send(json!({ "event": event }).to_string()).is_ok()
            }
        }
    }

    fn is_open(&self) -> bool {
        !matches!(self, Link::Phone { messages, .. } if messages.is_closed())
    }

    /// Whether someone could see a draft that is given back here.
    fn shows_chats(&self) -> bool {
        self.is_open() && !matches!(self, Link::Phone { alerts: true, .. })
    }
}

struct Run {
    /// Tells this turn from a later one in a chat with the same id.
    turn: String,
    /// Whose plan it is written on.
    account: String,
    chat: Conversation,
    state: RunState,
    cancel: CancellationToken,
    replies: UnboundedSender<PermissionReply>,
    notes: UnboundedSender<Note>,
    changes: UnboundedSender<Picked>,
    unsaved: bool,
    saved_at: Instant,
}

impl Run {
    fn apply(&mut self, event: &ProviderEvent) {
        apply_to(&mut self.chat.messages, event);
        let permissions = &mut self.state.permissions;
        match event {
            ProviderEvent::Session { session_id } => self.chat.meta.session_id = Some(session_id.clone()),
            ProviderEvent::ModeChanged { mode } => self.chat.meta.mode = mode.clone(),
            ProviderEvent::Status { text } => self.state.status = text.clone(),
            ProviderEvent::PermissionRequest { .. } => {
                let mut request = json!(event);
                request.as_object_mut().expect("events are objects").remove("type");
                permissions.push(request);
            }
            ProviderEvent::PermissionClosed { id } => permissions.retain(|p| p["id"] != id.as_str()),
            _ => {}
        }
    }
}

#[derive(Default)]
struct State {
    links: Vec<(Client, Link)>,
    runs: HashMap<String, Run>,
    queues: HashMap<String, Vec<QueuedMessage>>,
    /// Drafts to give back to clients that are away, such as a phone that went to sleep.
    unclaimed: Vec<(Client, ServerEvent)>,
    overnight: Option<Value>,
    /// How much of each account's plan is used, as last heard.
    usage: HashMap<String, Vec<UsageWindow>>,
    /// Where the Claude app can control a chat, for chats that allow it.
    remote_links: HashMap<String, String>,
    /// Jobs and schedules, for chats that have any.
    background: HashMap<String, Background>,
    /// How chats in the cloud stand over there.
    cloud: HashMap<String, CloudChat>,
    /// When each of those was last read since the app started, and how new it was.
    cloud_read: HashMap<String, (Instant, i64)>,
    /// Counts `TurnEvents` batches.
    seq: u64,
}

impl State {
    fn emit(&mut self, event: ServerEvent) {
        self.links.retain(|(_, link)| link.send(&event));
    }

    fn is_connected(&self, client: &Client) -> bool {
        self.links.iter().any(|(c, link)| c == client && link.is_open())
    }

    fn set_queue(&mut self, id: &str, items: Vec<QueuedMessage>) {
        self.emit(ServerEvent::Queue { id: id.into(), items: items.clone() });
        if items.is_empty() {
            self.queues.remove(id);
        } else {
            self.queues.insert(id.into(), items);
        }
    }

    fn set_remote_link(&mut self, id: &str, url: Option<String>) {
        match &url {
            Some(url) => self.remote_links.insert(id.into(), url.clone()),
            None => self.remote_links.remove(id),
        };
        self.emit(ServerEvent::RemoteLink { id: id.into(), url });
    }

    fn set_background(&mut self, store: &Store, id: &str, background: Background) {
        let old = match background.is_empty() {
            true => self.background.remove(id),
            false => self.background.insert(id.into(), background.clone()),
        };
        if old.unwrap_or_default().schedules != background.schedules {
            let _ = store.save_schedules(id, &background.schedules);
        }
        self.emit(ServerEvent::Background { id: id.into(), background });
    }

    fn set_cloud(&mut self, chat: CloudChat) {
        if self.cloud.get(&chat.id) != Some(&chat) {
            self.cloud.insert(chat.id.clone(), chat.clone());
            self.emit(ServerEvent::Cloud { id: chat.id.clone(), chat });
        }
    }

    /// The turn did not finish, so queued messages go back to whoever wrote them instead
    /// of being sent blind.
    fn return_queue(&mut self, id: &str, queue: Vec<QueuedMessage>) {
        let mut returned: Vec<(Client, Draft)> = vec![];
        for QueuedMessage { client, draft, .. } in queue {
            let index = returned.iter().position(|(c, _)| *c == client).unwrap_or_else(|| {
                returned.push((client, Draft::default()));
                returned.len() - 1
            });
            let whole = &mut returned[index].1;
            let texts = [whole.text.as_str(), draft.text.trim()];
            whole.text = texts.into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
            for path in draft.attachments {
                if !whole.attachments.contains(&path) {
                    whole.attachments.push(path);
                }
            }
        }
        for (client, draft) in returned.into_iter().filter(|(client, _)| *client != Client::Host) {
            let event = ServerEvent::QueueReturned { id: id.into(), client: client.id().into(), draft };
            if !self.links.iter().any(|(c, link)| *c == client && link.shows_chats()) {
                self.unclaimed.push((client, event.clone()));
            }
            self.emit(event);
        }
        self.set_queue(id, vec![]);
    }
}

/// Owns every chat. The desktop window and paired phones are equal clients of it.
pub struct Hub {
    pub store: Store,
    registry: ProviderRegistry,
    /// Working folder for chats where the user has not chosen one.
    workspace: PathBuf,
    /// Where pasted images are kept; files here belong to the chat they were pasted in.
    images: PathBuf,
    /// Media the page may load.
    pub shelf: Shelf,
    previews: Mutex<VecDeque<(String, String)>>,
    state: Mutex<State>,
    /// When the cloud was last looked at. Held meanwhile, so that everyone who asks shares one look.
    looked: tokio::sync::Mutex<Option<Instant>>,
    /// Set once, as the app starts.
    pub overnight: OnceLock<Arc<crate::overnight::Overnight>>,
    version: OnceLock<String>,
}

impl Hub {
    pub fn new(store: Store, registry: ProviderRegistry, workspace: PathBuf, images: PathBuf) -> Arc<Self> {
        let hub = Arc::new(Self {
            store,
            registry,
            workspace,
            images,
            shelf: Shelf::default(),
            previews: Mutex::default(),
            state: Mutex::default(),
            looked: Default::default(),
            overnight: OnceLock::new(),
            version: OnceLock::new(),
        });
        for provider in hub.registry.all() {
            let [turns, again, links, beside, tools] = [(); 5].map(|_| Arc::downgrade(&hub));
            provider.on_outside(Outside {
                turn: Arc::new(move |id, text| turns.upgrade()?.outside_turn(id, text)),
                resume: Arc::new(move |id, turn| again.upgrade()?.resume_turn(id, turn)),
                link: Arc::new(move |id, url| {
                    if let Some(hub) = links.upgrade() {
                        hub.state.lock().unwrap().set_remote_link(id, url);
                    }
                }),
                background: Arc::new(move |id, background| {
                    if let Some(hub) = beside.upgrade() {
                        hub.state.lock().unwrap().set_background(&hub.store, id, background);
                    }
                }),
                tools: Arc::new(move |id, message| tools.upgrade().map_or(Value::Null, |hub| hub.answer_tools(id, message))),
            });
        }
        hub
    }

    /// Goes on with whatever kept running while the app was closed. Call once, before anyone
    /// connects. After an update, replies that were cut off by it are carried on as well.
    pub async fn pick_up(self: &Arc<Self>, version: &str) {
        let _ = self.version.set(version.into());
        for (id, mut schedules) in self.store.schedules().unwrap_or_default() {
            schedules.retain(|schedule| !schedule.is_over(now_ms()));
            let asleep = Background { schedules, asleep: true, ..Default::default() };
            self.state.lock().unwrap().set_background(&self.store, &id, asleep);
        }
        for provider in self.registry.all() {
            provider.reattach().await;
        }
        let closing: Closing = self.store.closing();
        {
            let state = &mut *self.state.lock().unwrap();
            for (id, left) in closing.queues {
                let queue = left.into_iter().map(|Left { id, draft, client, sending }| QueuedMessage {
                    id,
                    draft,
                    client: client.into(),
                    sending,
                });
                if state.runs.contains_key(&id) {
                    state.queues.insert(id, queue.collect());
                } else {
                    state.return_queue(&id, queue.collect());
                }
            }
        }
        if closing.version != version {
            for id in self.cut_off() {
                let _ = self.send(id, Draft { text: CARRY_ON.into(), ..Default::default() }, None, Client::Host);
            }
        }
        let _ = self.store.save_closing(&Closing { version: version.into(), ..Default::default() });
    }

    /// Chats whose reply stopped in the middle, moments ago.
    fn cut_off(&self) -> Vec<String> {
        let chats = self.store.list().unwrap_or_default();
        let fresh = |meta: &ConversationMeta| {
            let written = claude_past::last_written(meta.cwd.as_deref()?, meta.session_id.as_deref()?)?;
            Some(written > now_ms() - CUT_LIMIT)
        };
        let unfinished = |id: &str| {
            let chat = self.store.get(id).ok()?;
            let last = chat.messages.last()?;
            Some(last["role"] == "assistant" && last["summary"].is_null() && last["error"].is_null())
        };
        let running = |id: &str| self.state.lock().unwrap().runs.contains_key(id);
        let recent = chats.into_iter().filter(|meta| meta.updated_at > now_ms() - RECENT && meta.archived_at.is_none() && !running(&meta.id));
        let cut = recent.filter(|meta| fresh(meta) == Some(true) && unfinished(&meta.id) == Some(true));
        cut.map(|meta| meta.id).collect()
    }

    // Clients

    fn connect(&self, state: &mut State, client: Client, link: Link) -> Result<Snapshot, String> {
        let snapshot = Snapshot {
            client: client.id().into(),
            remote: matches!(client, Client::Phone(_)),
            settings: self.store.settings()?,
            providers: self.registry.all().iter().map(|p| p.info()).collect(),
            chats: self.store.list()?,
            arrangement: self.store.arrangement()?,
            runs: state.runs.iter().map(|(id, run)| (id.clone(), run.state.clone())).collect(),
            queues: state.queues.clone(),
            overnight: state.overnight.clone(),
            usage: state.usage.clone(),
            remote_links: state.remote_links.clone(),
            background: state.background.clone(),
            cloud: state.cloud.clone(),
            version: self.version.get().cloned().unwrap_or_default(),
            total_memory: job::total_memory(),
        };
        for (owner, event) in mem::take(&mut state.unclaimed) {
            if owner == client && link.shows_chats() {
                link.send(&event);
            } else {
                state.unclaimed.push((owner, event));
            }
        }
        state.links.push((client, link));
        Ok(snapshot)
    }

    /// Replaces the channel of a window that was open before, which a reload leaves behind.
    pub fn connect_desktop(&self, events: Channel<ServerEvent>) -> Result<Snapshot, String> {
        let state = &mut *self.state.lock().unwrap();
        state.links.retain(|(client, _)| *client != Client::Desktop);
        self.connect(state, Client::Desktop, Link::Desktop(events))
    }

    /// Checks the token and connects in one step, so a phone revoked meanwhile cannot slip in.
    /// None if the token is wrong. `open` is cancelled when the phone has to go.
    pub fn connect_phone(
        &self,
        token: &str,
        alerts: bool,
        messages: Sender<String>,
        open: &CancellationToken,
    ) -> Result<Option<(String, Snapshot)>, String> {
        let state = &mut *self.state.lock().unwrap();
        let hash = Sha256::digest(token);
        let mut devices = self.store.devices()?.into_iter();
        let Some(Device { id, .. }) = devices.find(|d| d.token_hash[..].ct_eq(&hash[..]).into()) else {
            return Ok(None);
        };
        self.store.device_seen(&id, now_ms())?;
        let link = Link::Phone { messages, alerts, _open: open.clone().drop_guard() };
        let snapshot = self.connect(state, Client::Phone(id.clone()), link)?;
        Ok(Some((id, snapshot)))
    }

    pub fn revoke_phone(&self, device: &str) -> Result<(), String> {
        let state = &mut *self.state.lock().unwrap();
        self.store.remove_device(device)?;
        let phone = Client::Phone(device.into());
        state.links.retain(|(client, _)| *client != phone);
        state.unclaimed.retain(|(client, _)| *client != phone);
        Ok(())
    }

    pub fn is_phone_connected(&self, device: &str) -> bool {
        self.state.lock().unwrap().is_connected(&Client::Phone(device.into()))
    }

    // Chats

    /// The chat as it stands, including a reply still being written.
    fn chat(&self, state: &State, id: &str) -> Result<Conversation, String> {
        state.runs.get(id).map_or_else(|| self.store.get(id), |run| Ok(run.chat.clone()))
    }

    /// The chat for someone who opens it. One in the cloud is read again, which has to be waited
    /// for the first time.
    pub async fn open(self: &Arc<Self>, id: &str) -> Result<FetchedConversation, String> {
        if let Some(chat) = self.store.find(id)?.filter(|chat| self.cloud_of(&chat.meta).is_some()) {
            let reading = self.clone().read_cloud(id.into());
            if chat.messages.is_empty() {
                reading.await?;
            } else {
                tokio::spawn(reading);
            }
        }
        self.conversation(id)
    }

    pub fn conversation(&self, id: &str) -> Result<FetchedConversation, String> {
        self.catch_up(id)?;
        let state = self.state.lock().unwrap();
        Ok(FetchedConversation { chat: self.chat(&state, id)?, seq: state.seq })
    }

    /// Reads what a chat from another app has gained since. A long one takes a moment, so this
    /// comes before anything that locks the hub.
    fn catch_up(&self, id: &str) -> Result<(), String> {
        let behind = |origin: &Origin| origin.following && claude_past::stamp(Path::new(&origin.transcript)) != origin.read;
        let Some(origin) = self.store.origin(id)?.filter(behind) else { return Ok(()) };
        // Once the transcript is gone, the copy here is all there is.
        let Some(read) = claude_past::stamp(Path::new(&origin.transcript)) else { return Ok(()) };
        let messages = claude_past::messages(Path::new(&origin.transcript), &self.images)?;
        let _state = self.state.lock().unwrap();
        // It may have gone on here in the meantime.
        if self.store.origin(id)?.is_some_and(|now| now.following) {
            self.store.save_messages(id, &messages)?;
            self.store.save_origin(&Origin { read: Some(read), ..origin })?;
        }
        Ok(())
    }

    /// Brings in the chats the owner has in other apps, and what changed about them there.
    /// One that was continued or deleted here is left alone.
    pub fn follow_past(&self, found: Vec<Past>) -> Result<(), String> {
        let state = &mut *self.state.lock().unwrap();
        let settings = self.store.settings()?;
        let chats = self.store.list()?;
        let own: HashSet<&String> = chats.iter().filter_map(|chat| chat.session_id.as_ref()).collect();
        let origins: HashMap<String, Origin> = self.store.origins()?.into_iter().map(|o| (o.key.clone(), o)).collect();
        for past in found {
            let transcript = past.transcript.to_string_lossy().into_owned();
            match origins.get(&past.key) {
                None if own.contains(&past.session_id) => {}
                None => {
                    let id = random::<16>();
                    // Never asking has to be chosen here again.
                    let mode = if past.mode == BYPASS { settings.mode.clone() } else { past.mode };
                    let meta = ConversationMeta {
                        id: id.clone(),
                        title: past.title.clone(),
                        provider: "claude-cli".into(),
                        model: past.model,
                        effort: past.effort,
                        mode,
                        pace: settings.pace.clone(),
                        cwd: past.cwd,
                        session_id: Some(past.session_id.clone()),
                        updated_at: past.updated_at,
                        setup: None,
                        pinned: past.pinned,
                        icon: None,
                        tint: None,
                        account: None,
                        parent: None,
                        archived_at: past.archived.then_some(past.updated_at),
                    };
                    self.store.save(&Conversation { meta: meta.clone(), messages: vec![] })?;
                    self.store.save_origin(&Origin {
                        key: past.key,
                        chat: id,
                        session_id: past.session_id,
                        transcript,
                        title: past.title,
                        following: true,
                        read: None,
                        pinned: past.pinned,
                        archived: past.archived,
                    })?;
                    state.emit(ServerEvent::Chat { meta });
                }
                Some(origin) if !origin.following && past.pinned == origin.pinned => {}
                Some(origin) => {
                    let Some(old) = chats.iter().find(|chat| chat.id == origin.chat) else { continue };
                    let mut meta = old.clone();
                    let mut seen = Origin { pinned: past.pinned, archived: past.archived, ..origin.clone() };
                    // A name or a pin given here stays, until it changes over there. So does putting it away.
                    if past.pinned != origin.pinned {
                        meta.pinned = past.pinned;
                    }
                    if origin.following {
                        (meta.updated_at, meta.session_id) = (past.updated_at, Some(past.session_id.clone()));
                        if past.title != origin.title {
                            meta.title = past.title.clone();
                        }
                        if past.archived != origin.archived {
                            meta.archived_at = past.archived.then_some(past.updated_at);
                        }
                        seen = Origin { session_id: past.session_id, transcript, title: past.title, ..seen };
                    }
                    if seen != *origin {
                        self.store.save_origin(&seen)?;
                    }
                    if meta != *old {
                        self.store.save_meta(&meta)?;
                        state.emit(ServerEvent::Chat { meta });
                    }
                }
            }
        }
        Ok(())
    }

    fn change(
        &self,
        id: &str,
        change: impl FnOnce(&mut ConversationMeta) -> Result<(), String>,
    ) -> Result<(), String> {
        let state = &mut *self.state.lock().unwrap();
        let mut meta = self.chat(state, id)?.meta;
        change(&mut meta)?;
        self.store.save_meta(&meta)?;
        if let Some(run) = state.runs.get_mut(id) {
            run.chat.meta = meta.clone();
        }
        state.emit(ServerEvent::Chat { meta });
        Ok(())
    }

    pub async fn rename(&self, id: &str, title: String) -> Result<(), String> {
        self.change_in_cloud(id, CloudChange::Title(&title)).await?;
        self.change(id, |meta| {
            meta.title = title;
            Ok(())
        })
    }

    pub async fn pin(&self, id: &str, pinned: bool) -> Result<(), String> {
        self.change_in_cloud(id, CloudChange::Pinned(pinned)).await?;
        self.change(id, |meta| {
            meta.pinned = pinned;
            Ok(())
        })
    }

    /// Keeps how the list of chats is arranged, without what is gone by now.
    pub fn arrange(&self, mut arrangement: Arrangement) -> Result<(), String> {
        let state = &mut *self.state.lock().unwrap();
        let chats: HashSet<String> = self.store.list()?.into_iter().map(|chat| chat.id).collect();
        let Arrangement { folders, order, places } = &mut arrangement;
        folders.truncate(MAX_FOLDERS);
        for folder in &mut *folders {
            folder.name = folder.name.trim().chars().take(MAX_FOLDER_NAME).collect();
            if folder.name.is_empty() {
                return Err("A folder needs a name.".into());
            }
        }
        let mut seen = HashSet::new();
        order.retain(|id| chats.contains(id) && seen.insert(id.clone()));
        places.retain(|chat, folder| chats.contains(chat) && folders.iter().any(|known| known.id == *folder));
        self.store.save_arrangement(&arrangement)?;
        state.emit(ServerEvent::Arrangement { arrangement });
        Ok(())
    }

    /// Which form of Clank stands for the chat, and in which colour; None leaves it to the interface.
    pub fn set_icon(&self, id: &str, icon: Option<String>, tint: Option<u8>) -> Result<(), String> {
        let plain = |icon: &String| icon.len() <= MAX_ICON && icon.bytes().all(|b| b.is_ascii_alphanumeric());
        if !icon.as_ref().is_none_or(plain) {
            return Err("There is no such icon.".into());
        }
        self.change(id, |meta| {
            (meta.icon, meta.tint) = (icon, tint);
            Ok(())
        })
    }

    pub fn set_options(&self, id: &str, options: ChatOptions, client: &Client) -> Result<(), String> {
        let (pace, cpu) = (options.pace.clone(), options.setup.as_ref().and_then(|setup| setup.cpu));
        let picked = Picked { model: options.model.clone(), effort: options.effort.clone(), mode: options.mode.clone() };
        self.change(id, |meta| {
            if let Client::Phone(_) = client {
                self.check_options(&options, Some(meta))?;
            }
            let ChatOptions { provider, model, effort, mode, pace, setup, cwd, account, parent: _ } = options;
            let session_id = meta.session_id.take().filter(|_| meta.provider == provider);
            *meta = ConversationMeta { provider, model, effort, mode, pace, setup, cwd, account, session_id, ..meta.clone() };
            Ok(())
        })?;
        // A reply being written goes on with them at once.
        if let Some(run) = self.state.lock().unwrap().runs.get(id) {
            let _ = run.changes.send(picked);
        }
        pace::apply(&self.store.settings()?, Some((id, &pace, cpu)));
        Ok(())
    }

    /// Puts a chat away, which ends what it has going on, or brings it back. Its lanes go and come along,
    /// except in the cloud, where each one is on its own.
    pub async fn archive(&self, id: &str, archived: bool) -> Result<(), String> {
        let chats = self.store.list()?;
        let chat = chats.iter().find(|chat| chat.id == id).ok_or("That chat no longer exists.")?;
        if chat.archived_at.is_some() == archived {
            return Ok(());
        }
        self.change_in_cloud(id, CloudChange::Archived(archived)).await?;
        let along = |lane: &&ConversationMeta| lane.parent.as_deref() == Some(id) && lane.archived_at == chat.archived_at && self.cloud_of(lane).is_none();
        let at = archived.then(now_ms);
        for ConversationMeta { id, .. } in iter::once(chat).chain(chats.iter().filter(along)) {
            self.change(id, |meta| {
                meta.archived_at = at;
                Ok(())
            })?;
            if archived {
                self.stop(id);
                self.release(id).await;
            }
        }
        Ok(())
    }

    fn is_archived(&self, id: &str) -> bool {
        self.store.list().is_ok_and(|chats| chats.iter().any(|chat| chat.id == id && chat.archived_at.is_some()))
    }

    pub async fn delete(&self, id: &str) -> Result<(), String> {
        if self.store.find(id)?.is_some_and(|chat| self.cloud_of(&chat.meta).is_some()) {
            return Err("Cloud sessions can be archived here, but only deleted on claude.ai.".into());
        }
        self.forget(&mut self.state.lock().unwrap(), id)?;
        self.release(id).await;
        Ok(())
    }

    fn forget(&self, state: &mut State, id: &str) -> Result<(), String> {
        let chat = self.chat(state, id);
        self.store.delete(id)?;
        if let Ok(Conversation { messages, .. }) = chat {
            // A chat that was taken back shares its pictures with the one it was before.
            // shortcut: what only the one deleted first has stays on disk, compare the two if that ever adds up
            let first = messages.first().and_then(|message| message["id"].as_str()).unwrap_or_default();
            if first.is_empty() || self.store.messages_with(first)?.is_empty() {
                images::remove_pasted(&self.images, &messages);
                for path in self.fetched(&messages).values().filter(|path| path.parent() == Some(&self.images)) {
                    let _ = fs::remove_file(path);
                }
            }
        }
        self.store.stop_following(id)?;
        if let Some(run) = state.runs.remove(id) {
            run.cancel.cancel();
        }
        state.queues.remove(id);
        state.remote_links.remove(id);
        state.background.remove(id);
        state.cloud.remove(id);
        state.cloud_read.remove(id);
        self.store.save_schedules(id, &[])?;
        state.emit(ServerEvent::ChatDeleted { id: id.into() });
        Ok(())
    }

    async fn release(&self, id: &str) {
        for provider in self.registry.all() {
            provider.release(id).await;
        }
    }

    // Chats in the cloud

    /// The provider of a chat that runs on its provider's own computers.
    fn cloud_of(&self, meta: &ConversationMeta) -> Option<Arc<dyn Provider>> {
        self.registry.get(&meta.provider).ok().filter(|provider| provider.info().cloud)
    }

    async fn change_in_cloud(&self, id: &str, change: CloudChange<'_>) -> Result<(), String> {
        let Some(meta) = self.store.find(id)?.map(|chat| chat.meta) else { return Ok(()) };
        let Some(provider) = self.cloud_of(&meta) else { return Ok(()) };
        let account = self.account_for(&self.state.lock().unwrap(), &meta);
        provider.change_cloud_chat(&self.store.settings()?, &account, id, change).await
    }

    /// Keeps up with every account's chats in the cloud, for as long as the app runs.
    pub async fn watch_cloud(self: Arc<Self>) {
        loop {
            self.look_in_cloud(FRESH).await;
            let working = self.state.lock().unwrap().cloud.values().any(|chat| chat.status == CloudStatus::Working);
            sleep(if working { LOOK_SOON } else { LOOK_AGAIN }).await;
        }
    }

    /// Looks for news, unless that was done less than `age` ago.
    pub async fn look_in_cloud(self: &Arc<Self>, age: Duration) {
        let mut looked = self.looked.lock().await;
        if looked.is_some_and(|at| at.elapsed() < age) {
            return;
        }
        let accounts = self.store.settings().map(|settings| settings.accounts).unwrap_or_default();
        for account in iter::once(OWN.into()).chain(accounts.into_iter().map(|account| account.id)) {
            // An account that is signed out, or cannot be reached now, keeps the chats that are known.
            if let Err(error) = self.follow_cloud(&account).await {
                eprintln!("Could not look for chats in the cloud: {error}");
            }
        }
        *looked = Some(Instant::now());
    }

    /// Takes over the chats an account has in the cloud, and lets go of those that are no longer there.
    async fn follow_cloud(self: &Arc<Self>, account: &str) -> Result<(), String> {
        for provider in self.registry.all().iter().filter(|provider| provider.info().cloud) {
            let found = provider.cloud_chats(&self.store.settings()?, account).await?;
            let name = provider.info().id;
            let state = &mut *self.state.lock().unwrap();
            let settings = self.store.settings()?;
            if known_account(&settings, account) != account {
                return Ok(());
            }
            let chats = self.store.list()?;
            let theirs = chats.iter().filter(|chat| chat.provider == name && chat.account.as_deref() == Some(account));
            for gone in theirs.filter(|chat| !found.iter().any(|now| now.id == chat.id)) {
                self.forget(state, &gone.id)?;
            }
            for chat in found {
                let old = chats.iter().find(|old| old.id == chat.id);
                let running = state.runs.contains_key(&chat.id);
                let (title, model, effort) = (chat.title.clone(), chat.model.clone(), chat.effort.clone());
                let (pinned, parent) = (chat.pinned, chat.parent.clone());
                match old {
                    None => {
                        let meta = ConversationMeta {
                            id: chat.id.clone(),
                            title,
                            provider: name.into(),
                            model,
                            effort,
                            mode: settings.mode.clone(),
                            pace: settings.pace.clone(),
                            cwd: None,
                            session_id: Some(chat.id.clone()),
                            updated_at: chat.updated_at,
                            setup: None,
                            pinned,
                            icon: None,
                            tint: None,
                            account: Some(account.into()),
                            parent,
                            archived_at: chat.archived.then_some(chat.updated_at),
                        };
                        self.store.save(&Conversation { meta: meta.clone(), messages: vec![] })?;
                        state.emit(ServerEvent::Chat { meta });
                    }
                    Some(old) if !running => {
                        let updated_at = old.updated_at.max(chat.updated_at);
                        let archived_at = chat.archived.then(|| old.archived_at.unwrap_or(chat.updated_at));
                        let meta = ConversationMeta { title, model, effort, pinned, parent, updated_at, archived_at, ..old.clone() };
                        if meta != *old {
                            self.store.save_meta(&meta)?;
                            state.emit(ServerEvent::Chat { meta });
                        }
                    }
                    Some(_) => {}
                }
                // One that was opened here is followed as soon as it goes on over there.
                if chat.status == CloudStatus::Working && !running && state.cloud_read.contains_key(&chat.id) {
                    tokio::spawn(self.clone().read_cloud(chat.id.clone()));
                }
                state.set_cloud(chat);
            }
        }
        Ok(())
    }

    /// Reads what was said in a chat in the cloud, and follows it if it is at work.
    async fn read_cloud(self: Arc<Self>, id: String) -> Result<(), String> {
        let Some(meta) = self.store.find(&id)?.map(|chat| chat.meta) else { return Ok(()) };
        let Some(provider) = self.cloud_of(&meta) else { return Ok(()) };
        let (known, account) = {
            let state = self.state.lock().unwrap();
            let read = state.cloud_read.get(&id);
            if state.runs.contains_key(&id) || read.is_some_and(|(at, _)| at.elapsed() < JUST_READ) {
                return Ok(());
            }
            (read.map(|(_, updated_at)| *updated_at), self.account_for(&state, &meta))
        };
        let (chat, messages) = provider.cloud_chat(&self.store.settings()?, &account, &id, known, &self.images).await?;
        let state = &mut *self.state.lock().unwrap();
        // It may have gone on here in the meantime, or be gone.
        let Some(mut now) = self.store.find(&id)?.filter(|_| !state.runs.contains_key(&id)) else { return Ok(()) };
        state.cloud_read.insert(id, (Instant::now(), chat.updated_at));
        let mut working = chat.status == CloudStatus::Working;
        if let Some(messages) = messages.filter(|messages| *messages != now.messages) {
            // Said just now, and about to be answered.
            working |= messages.last().is_some_and(|message| message["role"] == "user");
            now.messages = messages;
            // Whoever shows it fetches it again when it gets newer.
            now.meta.updated_at = chat.updated_at.max(now.meta.updated_at + 1);
            self.store.save(&now)?;
            state.emit(ServerEvent::Chat { meta: now.meta.clone() });
        }
        state.set_cloud(chat);
        if working {
            self.start(state, now, None, None);
        }
        Ok(())
    }

    /// Brings files that were sent in a chat in the cloud to this PC, unless they are here already.
    /// Returns where each of them is, and leaves out what did not arrive.
    pub async fn fetch_files(&self, id: &str, files: &[String], into: SaveIn) -> Result<HashMap<String, PathBuf>, String> {
        let chat = self.conversation(id)?.chat;
        let provider = self.cloud_of(&chat.meta).ok_or("Only files from a cloud session have to be downloaded.")?;
        let mut places = self.store.fetched(files)?;
        let mut wanted: HashMap<String, SentFile> = sent_files(&chat.messages).filter_map(|file| Some((file.id.clone()?, file))).collect();
        wanted.retain(|id, _| files.contains(id) && !places.contains_key(id));
        if wanted.is_empty() {
            return Ok(places);
        }
        let folder = if into == SaveIn::Downloads { downloads()? } else { self.images.clone() };
        let account = self.account_for(&self.state.lock().unwrap(), &chat.meta);
        let wanted: Vec<SentFile> = wanted.into_values().collect();
        for (file, path) in provider.fetch_files(&self.store.settings()?, &account, &wanted, &folder).await? {
            self.store.save_fetched(&file, &path)?;
            places.insert(file, path);
        }
        Ok(places)
    }

    // Turns

    /// Starts a turn, or queues the message if one is running. `options` are for a chat
    /// that does not exist yet; without them it has to.
    pub fn send(
        self: &Arc<Self>,
        id: String,
        draft: Draft,
        options: Option<ChatOptions>,
        client: Client,
    ) -> Result<(), String> {
        self.catch_up(&id)?;
        // Only the app itself can tell that another chat wrote it.
        let draft = Draft { by: draft.by.filter(|_| client == Client::Host), ..draft };
        let state = &mut *self.state.lock().unwrap();
        self.check_draft(state, &draft, &client)?;
        if !draft.attachments.is_empty() && self.chat(state, &id).is_ok_and(|chat| self.cloud_of(&chat.meta).is_some()) {
            return Err("Files cannot be sent to a cloud session from here.".into());
        }
        let is_phone = matches!(client, Client::Phone(_));
        if state.runs.contains_key(&id) {
            let mut queue = state.queues.remove(&id).unwrap_or_default();
            queue.push(QueuedMessage { id: uuid(), draft, client, sending: false });
            state.set_queue(&id, queue);
            return Ok(());
        }
        let chat = match (self.store.find(&id)?, options) {
            (Some(chat), _) if chat.meta.archived_at.is_some() => return Err(ARCHIVED.into()),
            (Some(chat), _) => chat,
            (None, None) => return Err("That chat no longer exists.".into()),
            (None, Some(options)) => {
                let main = options.parent.as_deref().map(|id| self.main_chat(id)).transpose()?;
                if is_phone {
                    // A lane may do what its main chat may.
                    self.check_options(&options, main.as_ref())?;
                }
                let ChatOptions { provider, model, effort, mode, pace, setup, cwd, account, .. } = options;
                let title = title(&draft.text, &draft.attachments);
                let (session_id, updated_at) = (None, now_ms());
                let (pinned, icon, tint, parent) = (false, None, None, main.map(|main| main.id));
                let meta = ConversationMeta {
                    id, title, provider, model, effort, mode, pace, cwd, session_id, updated_at, setup, pinned, icon, tint, account, parent,
                    archived_at: None,
                };
                Conversation { meta, messages: vec![] }
            }
        };
        self.start(state, chat, Some(draft), None);
        Ok(())
    }

    fn check_draft(&self, state: &State, draft: &Draft, client: &Client) -> Result<(), String> {
        if draft.text.trim().is_empty() && draft.attachments.is_empty() {
            return Err("There is nothing to send.".into());
        }
        for path in draft.attachments.iter().filter(|_| matches!(client, Client::Phone(_))) {
            let pasted = Path::new(path).parent() == Some(&self.images);
            if !pasted && !self.shows(state, path, has_attachment)? {
                return Err("Phones can only attach their own pictures.".into());
            }
        }
        Ok(())
    }

    /// Takes a chat back to before one of the owner's messages, and goes on from there with what the message
    /// says now. That ends whatever the chat has going on. With `files`, what Claude changed since is put back.
    /// If more goes than the answer to that message, the chat as it was stays too, archived.
    pub async fn edit(self: &Arc<Self>, id: &str, message: &str, draft: Draft, files: bool, client: Client) -> Result<(), String> {
        let draft = Draft { by: None, ..draft };
        self.catch_up(id)?;
        let place = |chat: &Conversation| {
            let at = chat.messages.iter().position(|m| m["id"] == message && m["role"] == "user" && m["by"].is_null());
            at.ok_or("That message is not in the chat any more.")
        };
        {
            let state = self.state.lock().unwrap();
            self.check_draft(&state, &draft, &client)?;
            let chat = self.chat(&state, id)?;
            place(&chat)?;
            if chat.meta.archived_at.is_some() {
                return Err(ARCHIVED.into());
            }
            if self.cloud_of(&chat.meta).is_some() {
                return Err("Cloud sessions can only go back on claude.ai.".into());
            }
        }
        let is_busy = || self.state.lock().unwrap().runs.contains_key(id);
        let give_up_at = Instant::now() + STOP_LIMIT;
        while is_busy() {
            if Instant::now() > give_up_at {
                return Err("Claude did not stop. Try again in a moment.".into());
            }
            self.stop(id);
            sleep(FLUSH_EVERY).await;
        }
        self.release(id).await;

        let request = self.request(&self.state.lock().unwrap(), &self.store.get(id)?.meta);
        let chat = self.store.get(id)?;
        let (prompt, _) = spoken(&draft_of(&chat.messages[place(&chat)?]));
        let same = |m: &&Value| m["role"] == "user" && spoken(&draft_of(m)).0 == prompt;
        let later = chat.messages[place(&chat)? + 1..].iter().filter(same).count();
        let (session, transcript) = match &request.resume {
            Some(Resume::Own(id)) => (id.clone(), claude_past::transcript_of(&request.cwd.to_string_lossy(), id)),
            Some(Resume::Copy(file)) => (file.clone(), Some(PathBuf::from(file))),
            _ => (String::new(), None),
        };
        let point = transcript.and_then(|transcript| claude_past::find_prompt(&transcript, &prompt, later));
        if files {
            let point = point.as_ref().ok_or("Claude has no note of that message, so the files cannot be put back.")?;
            let provider = self.registry.get(&chat.meta.provider)?;
            provider.restore_files(&self.store.settings()?, &request, &point.prompt).await?;
        }

        let state = &mut *self.state.lock().unwrap();
        if state.runs.contains_key(id) {
            return Err("The chat went on in the meantime. Try again.".into());
        }
        let mut chat = self.store.get(id)?;
        let at = place(&chat)?;
        if chat.messages.len() > at + 2 {
            let ConversationMeta { title, session_id, .. } = chat.meta.clone();
            let meta = ConversationMeta {
                id: uuid(),
                title: format!("{title} (before the edit)"),
                // The transcript of another app is not to be written to.
                session_id: session_id.filter(|_| matches!(request.resume, Some(Resume::Own(_)))),
                pinned: false,
                parent: None,
                archived_at: Some(now_ms()),
                ..chat.meta.clone()
            };
            self.store.save(&Conversation { meta: meta.clone(), messages: chat.messages.clone() })?;
            state.emit(ServerEvent::Chat { meta });
        }
        let gone = chat.messages.split_off(at);
        let plans = |m: &Value| m["parts"].as_array().into_iter().flatten().any(|part| part["name"] == "CronCreate");
        if gone.iter().any(plans) {
            state.set_background(&self.store, id, Background::default());
        }
        let back = point.and_then(|point| point.before).filter(|_| at > 0).map(|entry| Resume::Until { session, entry });
        if back.is_none() {
            // What is left, if anything, is told again as text.
            chat.meta.session_id = None;
        }
        // With a later time, everyone who has the chat open reads it again.
        chat.meta.updated_at = now_ms();
        self.store.save(&chat)?;
        state.emit(ServerEvent::Chat { meta: chat.meta.clone() });
        self.start(state, chat, Some(draft), back);
        Ok(())
    }

    /// Without anything to say, a chat in the cloud is only followed. `back` is where to go on from, if that is
    /// not where the chat ended.
    fn start(self: &Arc<Self>, state: &mut State, mut chat: Conversation, draft: Option<Draft>, back: Option<Resume>) {
        let (prompt, images) = draft.as_ref().map(spoken).unwrap_or_default();
        let history = chat.messages.iter().map(|m| HistoryMessage {
            role: m["role"].as_str().unwrap_or_default().into(),
            text: message_text(m),
        });
        let news = draft.as_ref().and_then(|draft| news(&chat, &draft.text));
        let schedules = state.background.get(&chat.meta.id).map(|background| background.schedules.clone()).unwrap_or_default();
        let mut request = TurnRequest {
            schedules,
            prompt,
            images,
            news: news.clone(),
            history: history.filter(|m| !m.text.is_empty()).collect(),
            ..self.request(state, &chat.meta)
        };
        if back.is_some() {
            // Until the copy has an id of its own, going on must not lead to the session it was made from.
            (request.resume, chat.meta.session_id) = (back, None);
        }
        let (id, provider) = (chat.meta.id.clone(), chat.meta.provider.clone());
        let control = self.begin(state, chat, draft.as_ref(), news);
        let turn = control.turn.id.clone();
        let (sender, inbox) = unbounded_channel();
        let events: EventSink = Arc::new(move |event| {
            let _ = sender.send(event);
        });
        let hub = self.clone();
        let work = async move {
            let settings = hub.store.settings()?;
            hub.registry.get(&provider)?.run_turn(&settings, request, events, control).await
        };
        tokio::spawn(self.clone().run(id, turn, inbox, work));
    }

    /// Shows a turn that began without us, such as from the Claude app. The provider sends
    /// its events, and `Done` or `Failed` last, into the returned sink.
    fn outside_turn(self: &Arc<Self>, id: &str, text: Option<String>) -> Option<(EventSink, TurnControl)> {
        let state = &mut *self.state.lock().unwrap();
        if state.runs.contains_key(id) {
            return None;
        }
        let chat = self.store.get(id).ok()?;
        let draft = text.map(|text| Draft { text, ..Default::default() });
        let control = self.begin(state, chat, draft.as_ref(), None);
        Some(self.follow_outside(id, control))
    }

    /// Shows a turn that went on while the app was closed. Its events come again from the start,
    /// so the reply starts out empty, and whatever came after it goes.
    fn resume_turn(self: &Arc<Self>, id: &str, turn: &Turn) -> Option<(EventSink, TurnControl)> {
        let state = &mut *self.state.lock().unwrap();
        if state.runs.contains_key(id) {
            return None;
        }
        let mut chat = self.store.get(id).ok()?;
        let at = chat.messages.iter().position(|message| message["id"] == turn.id.as_str())?;
        chat.messages.truncate(at);
        chat.messages.push(empty_reply(&turn.id, turn.started_at));
        let control = self.open_run(state, chat, turn.clone(), false);
        Some(self.follow_outside(id, control))
    }

    fn follow_outside(self: &Arc<Self>, id: &str, control: TurnControl) -> (EventSink, TurnControl) {
        let turn = control.turn.id.clone();
        let (sender, inbox) = unbounded_channel();
        let (end, mut ended) = unbounded_channel();
        let events: EventSink = Arc::new(move |event| {
            let _ = match event {
                ProviderEvent::Done { summary } => end.send(Ok(summary)).is_ok(),
                ProviderEvent::Failed { message } => end.send(Err(message)).is_ok(),
                event => sender.send(event).is_ok(),
            };
        });
        let work = async move {
            let cut_off = || Err("The reply was cut off before it finished.".into());
            ended.recv().await.unwrap_or_else(cut_off)
        };
        tokio::spawn(self.clone().run(id.into(), turn, inbox, work));
        (events, control)
    }

    /// Adds the messages of a new turn and tells every client. `news` is what the provider is told
    /// about the chat's setup along with the message.
    fn begin(&self, state: &mut State, mut chat: Conversation, draft: Option<&Draft>, news: Option<String>) -> TurnControl {
        let turn = Turn { id: random::<16>(), started_at: now_ms() };
        let user = draft.map(|draft| {
            let mut user = user_message(draft);
            if let Some(news) = news {
                user["setup"] = json!(news);
            }
            user
        });
        let reply = empty_reply(&turn.id, turn.started_at);
        chat.meta.updated_at = turn.started_at;
        chat.messages.extend(user.iter().chain([&reply]).cloned());
        let unsaved = self.store.save(&chat).is_err() || self.store.stop_following(&chat.meta.id).is_err();
        let meta = chat.meta.clone();
        let control = self.open_run(state, chat, turn, unsaved);
        let run = state.runs[&meta.id].state.clone();
        state.emit(ServerEvent::TurnStarted { meta, user, reply, run });
        control
    }

    fn open_run(&self, state: &mut State, chat: Conversation, turn: Turn, unsaved: bool) -> TurnControl {
        let run = RunState { started_at: turn.started_at, status: None, permissions: vec![] };
        let cancel = CancellationToken::new();
        let (sender, replies) = unbounded_channel();
        let (note_sender, notes) = unbounded_channel();
        let (change_sender, changes) = unbounded_channel();
        let control = TurnControl { turn: turn.clone(), cancel: cancel.clone(), replies, notes, changes };
        let account = self.account_for(state, &chat.meta);
        state.runs.insert(
            chat.meta.id.clone(),
            Run {
                turn: turn.id,
                account,
                chat,
                state: run,
                cancel,
                replies: sender,
                notes: note_sender,
                changes: change_sender,
                unsaved,
                saved_at: Instant::now(),
            },
        );
        control
    }

    async fn run(
        self: Arc<Self>,
        id: String,
        turn: String,
        mut inbox: UnboundedReceiver<ProviderEvent>,
        work: impl Future<Output = Result<TurnSummary, String>>,
    ) {
        let account = self.account_of(&id);
        let mut work = pin!(work);
        let mut tick = interval(FLUSH_EVERY);
        let result = loop {
            select! {
                result = &mut work => break result,
                _ = tick.tick() => self.advance(&id, &turn, &mut inbox, None),
            };
        };
        let last = match result {
            Ok(summary) => {
                let allowance = self.overnight.get().map(|overnight| &overnight.allowance);
                let share = allowance.zip(summary.cost).and_then(|(allowance, cost)| allowance.share(&account, cost));
                ProviderEvent::Done { summary: TurnSummary { share, ..summary } }
            }
            Err(message) => ProviderEvent::Failed { message },
        };
        if !self.advance(&id, &turn, &mut inbox, Some(last)) || self.is_archived(&id) {
            // The chat was deleted or put away while its provider was still winding down.
            self.release(&id).await;
        }
    }

    /// Applies what has arrived and passes it on, then ends the turn if `last` is given.
    /// False if the turn's chat is gone.
    fn advance(
        self: &Arc<Self>,
        id: &str,
        turn: &str,
        inbox: &mut UnboundedReceiver<ProviderEvent>,
        last: Option<ProviderEvent>,
    ) -> bool {
        let state = &mut *self.state.lock().unwrap();
        if state.runs.get(id).is_none_or(|run| run.turn != turn) {
            return false;
        }
        let ended = last.is_some();
        let completed = matches!(&last, Some(ProviderEvent::Done { summary }) if !summary.stopped);
        let arrived = iter::from_fn(|| inbox.try_recv().ok()).chain(last);
        let mut events: Vec<_> = arrived.collect();
        events.iter_mut().for_each(|event| self.keep_pictures(event));
        while let Some(at) = events.iter().position(|event| matches!(event, ProviderEvent::Heard { .. })) {
            let after = events.split_off(at + 1);
            let Some(ProviderEvent::Heard { id: item, text }) = events.pop() else { break };
            self.show_heard(state, id, &item, &text, events);
            events = after;
        }
        self.pass_on(state, id, events);
        if ended {
            self.finish(state, id, completed);
        }
        true
    }

    /// Puts a message that was sent in between where the model read it, after `events`, and
    /// starts a new reply below it.
    fn show_heard(&self, state: &mut State, id: &str, item: &str, text: &str, mut events: Vec<ProviderEvent>) {
        let mut queue = state.queues.get(id).cloned().unwrap_or_default();
        let at = queue.iter().position(|message| message.id == item);
        events.push(ProviderEvent::Done { summary: TurnSummary::default() });
        self.pass_on(state, id, events);
        let draft = match at {
            Some(at) => {
                let message = queue.remove(at);
                state.set_queue(id, queue);
                message.draft
            }
            // It was read before the app closed, and has left the queue since.
            None => unspoken(text),
        };
        let Some(run) = state.runs.get_mut(id) else { return };
        let (user, reply) = (user_message(&draft), empty_reply(&random::<16>(), now_ms()));
        run.chat.messages.extend([user.clone(), reply.clone()]);
        run.unsaved = true;
        let (meta, run) = (run.chat.meta.clone(), run.state.clone());
        state.emit(ServerEvent::TurnStarted { meta, user: Some(user), reply, run });
    }

    /// Applies events to a running chat and tells every client.
    fn pass_on(&self, state: &mut State, id: &str, events: Vec<ProviderEvent>) {
        let Some(run) = state.runs.get_mut(id) else { return };
        let before = run.chat.meta.clone();
        events.iter().for_each(|event| run.apply(event));
        run.unsaved |= !events.is_empty();
        if run.unsaved && run.saved_at.elapsed() >= SAVE_EVERY {
            run.unsaved = self.store.save(&run.chat).is_err();
            run.saved_at = Instant::now();
        }
        let meta = run.chat.meta.clone();
        if !events.is_empty() {
            state.seq += 1;
            state.emit(ServerEvent::TurnEvents { id: id.into(), seq: state.seq, events });
        }
        if meta != before {
            state.emit(ServerEvent::Chat { meta });
        }
    }

    fn keep_pictures(&self, event: &mut ProviderEvent) {
        if let ProviderEvent::ToolResult { media, .. } = event {
            let saved = media.iter().filter_map(|address| images::save_address(&self.images, address));
            *media = saved.map(|path| path.to_string_lossy().into_owned()).collect();
        }
    }

    fn finish(self: &Arc<Self>, state: &mut State, id: &str, completed: bool) {
        let Some(mut run) = state.runs.remove(id) else { return };
        let saved = self.store.save(&run.chat);
        let completed = completed && saved.is_ok();
        if let Err(message) = saved {
            run.apply(&ProviderEvent::Failed { message });
        }
        let reply = run.chat.messages.last().cloned().unwrap_or_default();
        state.emit(ServerEvent::TurnEnded { meta: run.chat.meta.clone(), reply });
        self.report_back(state, &run.chat, &run.turn);
        match state.queues.remove(id) {
            Some(mut queue) if completed => {
                let next = queue.remove(0);
                queue.iter_mut().for_each(|message| message.sending = false);
                state.set_queue(id, queue);
                return self.start(state, run.chat, Some(next.draft), None);
            }
            Some(queue) => state.return_queue(id, queue),
            None => {}
        }
        // Whether it is done or waits for an answer, only the cloud can say.
        if self.cloud_of(&run.chat.meta).is_some() {
            // One that was only followed came in two halves, which are whole once they are read again.
            let halves = run.chat.messages.iter().rev().nth(1).is_some_and(|before| before["role"] == "assistant");
            if halves {
                state.cloud_read.remove(id);
            }
            let (hub, id) = (self.clone(), id.to_string());
            tokio::spawn(async move {
                if halves {
                    let _ = hub.clone().read_cloud(id).await;
                }
                hub.look_in_cloud(Duration::ZERO).await;
            });
        }
    }

    pub async fn stop_job(&self, id: &str, job: &str) -> Result<(), String> {
        let provider = self.registry.get(&self.conversation(id)?.chat.meta.provider)?;
        provider.stop_job(id, job).await
    }

    pub fn stop(&self, id: &str) {
        if let Some(run) = self.state.lock().unwrap().runs.get(id) {
            run.cancel.cancel();
        }
    }

    /// `message` tells Claude why, or what to do instead, when the decision is to deny. `answers` has
    /// what was answered to each of its questions, by the question.
    pub fn answer(&self, id: &str, request_id: String, decision: Decision, message: Option<String>, answers: BTreeMap<String, String>) {
        let clip = |text: String| text.chars().take(MAX_REASON).collect();
        let message = message.filter(|m| decision == Decision::Deny && !m.trim().is_empty()).map(clip);
        let answers = answers.into_iter().map(|(question, answer)| (question, clip(answer))).collect();
        if let Some(run) = self.state.lock().unwrap().runs.get(id) {
            let _ = run.replies.send(PermissionReply { request_id, decision, message, answers });
        }
    }

    /// Hands back what it said. None if it is on its way already, and then it stays.
    pub fn remove_queued(&self, id: &str, item: &str) -> Option<Draft> {
        let state = &mut *self.state.lock().unwrap();
        let mut queue = state.queues.get(id)?.clone();
        let removed = queue.remove(queue.iter().position(|q| q.id == item && !q.sending)?);
        state.set_queue(id, queue);
        Some(removed.draft)
    }

    /// Hands a queued message to the reply being written, instead of keeping it for the next one.
    pub fn send_now(&self, id: &str, item: &str) {
        let state = &mut *self.state.lock().unwrap();
        let (Some(run), Some(mut queue)) = (state.runs.get(id), state.queues.get(id).cloned()) else { return };
        // Commands only work at the start of a turn.
        let ready = |m: &&mut QueuedMessage| m.id == item && !m.sending && !m.draft.text.trim().starts_with('/');
        let Some(message) = queue.iter_mut().find(ready) else { return };
        let (text, images) = spoken(&message.draft);
        message.sending = run.notes.send(Note { id: Some(item.into()), text, images }).is_ok();
        state.set_queue(id, queue);
    }

    /// Called as the app closes, so that the next start knows how things stood.
    pub fn save_running(&self) {
        let state = self.state.lock().unwrap();
        for run in state.runs.values() {
            let _ = self.store.save(&run.chat);
        }
        let left = |message: &QueuedMessage| Left {
            id: message.id.clone(),
            draft: message.draft.clone(),
            client: message.client.id().into(),
            sending: message.sending,
        };
        let queues = state.queues.iter().map(|(id, queue)| (id.clone(), queue.iter().map(left).collect())).collect();
        let _ = self.store.save_closing(&Closing { queues, ..self.store.closing() });
    }

    // Settings and providers

    pub fn save_settings(&self, wanted: Settings, client: &Client) -> Result<(), String> {
        let state = &mut *self.state.lock().unwrap();
        let settings = match client {
            Client::Phone(_) => {
                let current = self.store.settings()?;
                let Settings { theme, name, model, effort, mode, pace, loadouts, recent_skills, usage_look, usage_window, account, .. } =
                    wanted;
                if !["dark", "light", "system"].contains(&theme.as_str()) {
                    return Err("There is no such theme.".into());
                }
                self.check_account(&account)?;
                self.check_choices(&current.provider, &model, &effort, &mode, &pace, Some(&current.mode))?;
                for loadout in &loadouts {
                    let old = current.loadouts.iter().find(|old| old.id == loadout.id);
                    if old.is_none_or(|old| old.setup.can != loadout.setup.can) {
                        check_can(&loadout.setup.can)?;
                    }
                    if old.is_none_or(|old| old.cwd != loadout.cwd) {
                        self.check_folder(loadout.cwd.as_deref().unwrap_or_default())?;
                    }
                }
                Settings { theme, name, model, effort, mode, pace, loadouts, recent_skills, usage_look, usage_window, account, ..current }
            }
            _ => wanted,
        };
        let settings = Settings { account: in_use(&settings), ..settings };
        self.store.save_settings(&settings)?;
        pace::apply(&settings, None);
        state.emit(ServerEvent::Settings { settings });
        Ok(())
    }

    /// What a provider needs to work on a chat, with nothing to say yet.
    fn request(&self, state: &State, meta: &ConversationMeta) -> TurnRequest {
        let cwd = meta.cwd.as_ref().filter(|c| !c.is_empty());
        // Until it has a session of its own, a chat from another app goes on from a copy.
        let origin = self.store.origin(&meta.id).ok().flatten();
        let origin = origin.filter(|origin| meta.session_id.as_ref() == Some(&origin.session_id));
        let resume = match origin {
            Some(Origin { transcript, .. }) => Path::new(&transcript).is_file().then_some(Resume::Copy(transcript)),
            None => meta.session_id.clone().map(Resume::Own),
        };
        TurnRequest {
            conversation_id: meta.id.clone(),
            title: meta.title.clone(),
            prompt: String::new(),
            images: vec![],
            pasted: self.images.clone(),
            model: meta.model.clone(),
            effort: meta.effort.clone(),
            mode: meta.mode.clone(),
            pace: meta.pace.clone(),
            setup: meta.setup.clone(),
            news: None,
            schedules: vec![],
            cwd: cwd.map_or_else(|| self.workspace.clone(), PathBuf::from),
            resume,
            account: self.account_for(state, meta),
            history: vec![],
        }
    }

    /// Lets the Claude app control a chat, and returns the address it can be reached at.
    pub async fn set_remote_control(&self, id: &str, enabled: Option<bool>) -> Result<Option<String>, String> {
        let meta = self.conversation(id)?.chat.meta;
        let settings = self.store.settings()?;
        let provider = self.registry.get(&meta.provider)?;
        let request = self.request(&self.state.lock().unwrap(), &meta);
        provider.set_remote_control(&settings, &request, enabled).await
    }

    /// Brings the Claude app in line with the setting: the latest chats go in, so they can be
    /// reached without being opened here first, or every chat comes out.
    pub async fn follow_remote_setting(&self) -> Result<(), String> {
        let ids: Vec<String> = if self.store.settings()?.remote_control {
            let chats = self.store.list()?;
            let elsewhere: HashSet<String> =
                self.store.origins()?.into_iter().filter(|o| o.following).map(|o| o.chat).collect();
            let recent = |chat: &ConversationMeta| chat.updated_at > now_ms() - RECENT && !elsewhere.contains(&chat.id);
            let newest = chats.into_iter().filter(|chat| recent(chat) && chat.archived_at.is_none() && self.cloud_of(chat).is_none());
            newest.take(MAX_SHARED).map(|chat| chat.id).collect()
        } else {
            self.state.lock().unwrap().remote_links.keys().cloned().collect()
        };
        for id in ids {
            self.set_remote_control(&id, None).await?;
        }
        Ok(())
    }

    pub async fn provider_status(&self, provider: &str) -> Result<ProviderStatus, String> {
        let settings = self.store.settings()?;
        Ok(self.registry.get(provider)?.status(&settings).await)
    }

    // Accounts

    /// The one that is in use.
    pub fn account(&self) -> String {
        self.store.settings().map(|settings| in_use(&settings)).unwrap_or_default()
    }

    /// Changing accounts never ends what a chat left running: it moves over once that is done.
    fn account_for(&self, state: &State, meta: &ConversationMeta) -> String {
        let settings = self.store.settings().unwrap_or_default();
        let busy = state.background.get(&meta.id).filter(|background| !background.jobs.is_empty());
        let account = busy.map(|background| &background.account).or(meta.account.as_ref());
        account.map_or_else(|| in_use(&settings), |account| known_account(&settings, account))
    }

    /// The account a chat works as: right now, if it is writing a reply, or else from the next message on.
    pub fn account_of(&self, id: &str) -> String {
        let state = self.state.lock().unwrap();
        let running = state.runs.get(id).map(|run| run.account.clone());
        running.unwrap_or_else(|| self.store.get(id).map(|chat| self.account_for(&state, &chat.meta)).unwrap_or_default())
    }

    fn claude(&self) -> Result<PathBuf, String> {
        claude_cli::find_claude(&self.store.settings()?).ok_or_else(|| claude_cli::NOT_FOUND.into())
    }

    /// Who each account is, Claude Code's own first.
    pub async fn accounts(&self) -> Result<Vec<AccountStatus>, String> {
        let exe = self.claude()?;
        let mut all = vec![accounts::status(&exe, OWN).await?];
        for Account { id, .. } in self.store.settings()?.accounts {
            all.push(accounts::status(&exe, &id).await?);
        }
        Ok(all)
    }

    /// Makes room for another account, which still has to sign in.
    pub fn add_account(&self, name: &str) -> Result<String, String> {
        let id = random::<8>();
        self.change_settings(|settings| settings.accounts.push(Account { id: id.clone(), name: name.trim().into(), ..Default::default() }))?;
        Ok(id)
    }

    pub async fn sign_in(self: &Arc<Self>, id: &str) -> Result<(), String> {
        let settings = self.store.settings()?;
        if known_account(&settings, id) != id {
            return Err("There is no such account.".into());
        }
        accounts::sign_in(&self.claude()?, id).await?;
        let hub = self.clone();
        tokio::spawn(async move { hub.look_in_cloud(Duration::ZERO).await });
        Ok(())
    }

    /// Chats that worked as this account follow the setting again. Those in its cloud stay there.
    pub async fn remove_account(&self, id: &str) -> Result<(), String> {
        let settings = self.store.settings()?;
        if id == OWN || known_account(&settings, id) != id {
            return Err("There is no such account.".into());
        }
        self.change_settings(|settings| {
            settings.accounts.retain(|account| account.id != id);
            if settings.account == id {
                settings.account = OWN.into();
            }
        })?;
        for chat in self.store.list()?.into_iter().filter(|chat| chat.account.as_deref() == Some(id)) {
            if self.cloud_of(&chat).is_some() {
                self.forget(&mut self.state.lock().unwrap(), &chat.id)?;
                continue;
            }
            self.change(&chat.id, |meta| {
                meta.account = None;
                Ok(())
            })?;
        }
        self.state.lock().unwrap().usage.remove(id);
        accounts::remove(&self.claude()?, id).await
    }

    fn change_settings(&self, change: impl FnOnce(&mut Settings)) -> Result<(), String> {
        let mut settings = self.store.settings()?;
        change(&mut settings);
        self.save_settings(settings, &Client::Host)
    }

    pub async fn provider_catalog(&self, provider: &str, cwd: &str, account: Option<String>) -> Result<Catalog, String> {
        let mut settings = self.store.settings()?;
        settings.account = account.map_or_else(|| in_use(&settings), |account| known_account(&settings, &account));
        let folder = if Path::new(cwd).is_dir() { Path::new(cwd) } else { &self.workspace };
        self.registry.get(provider)?.catalog(&settings, folder).await
    }

    // Files

    pub fn save_image(&self, bytes: &[u8]) -> Result<PathBuf, String> {
        images::save(&self.images, bytes)
    }

    pub fn save_file(&self, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
        images::save_file(&self.images, name, bytes)
    }

    /// The pictures, video and sound that belong in a chat, by message. While Claude works this is
    /// asked for often, and then only the `Latest` replies can have changed.
    pub fn media(&self, id: &str, which: Which) -> Result<HashMap<String, Vec<Media>>, String> {
        let pick = |chat: &Conversation| {
            let (replies, sent): (Vec<&Value>, Vec<&Value>) = chat.messages.iter().partition(|m| m["role"] == "assistant");
            let skipped = if which == Which::Latest { replies.len().saturating_sub(LATEST) } else { 0 };
            let copy = |messages: &[&Value]| messages.iter().copied().cloned().collect::<Vec<_>>();
            (chat.meta.cwd.clone(), copy(&replies[skipped..]), if which == Which::All { copy(&sent) } else { vec![] })
        };
        let running = self.state.lock().unwrap().runs.get(id).map(|run| pick(&run.chat));
        let (cwd, replies, sent) = running.map_or_else(|| self.store.get(id).map(|chat| pick(&chat)), Ok)?;
        let cwd = cwd.filter(|c| !c.is_empty()).map_or_else(|| self.workspace.clone(), PathBuf::from);
        let mut files = Lookup::new(cwd, self.fetched(&replies));
        let mut found = media::in_replies(&replies, which == Which::All, &mut files, &self.shelf);
        found.extend(media::attached(&sent, &self.shelf));
        Ok(found)
    }

    /// Where the files handed over in these messages were saved, for those that had to be fetched.
    fn fetched(&self, messages: &[Value]) -> HashMap<String, PathBuf> {
        let ids: Vec<String> = sent_files(messages).filter_map(|file| file.id).collect();
        self.store.fetched(&ids).unwrap_or_default()
    }

    /// Phones may keep the files they are sent: those from the cloud, and those Claude handed over here.
    pub fn check_sent(&self, path: &str) -> Result<(), String> {
        if self.store.is_fetched(path)? {
            return Ok(());
        }
        self.check_file(path, has_sent)
    }

    /// Keeps a page for showing in a frame, and returns its id.
    pub fn add_preview(&self, html: String) -> String {
        let id = random::<16>();
        let mut previews = self.previews.lock().unwrap();
        previews.push_back((id.clone(), html));
        if previews.len() > MAX_PREVIEWS {
            previews.pop_front();
        }
        id
    }

    pub fn preview(&self, id: &str) -> Option<String> {
        self.previews.lock().unwrap().iter().find(|(known, _)| known == id).map(|(_, html)| html.clone())
    }

    // Limits for phones

    fn check_choices(
        &self,
        provider: &str,
        model: &str,
        effort: &str,
        mode: &str,
        pace: &str,
        current_mode: Option<&str>,
    ) -> Result<(), String> {
        let modes = self.registry.get(provider)?.info().modes;
        let allowed = mode != BYPASS && modes.iter().any(|m| m.id == mode);
        if !allowed && current_mode != Some(mode) {
            return Err("That permission mode cannot be chosen from a phone.".into());
        }
        // They become command line arguments, and must not pass for options.
        if model.starts_with('-') || effort.starts_with('-') || !["blitz", "balanced", "quiet"].contains(&pace) {
            return Err("There is no such model, effort or pace.".into());
        }
        Ok(())
    }

    fn check_options(&self, options: &ChatOptions, current: Option<&ConversationMeta>) -> Result<(), String> {
        let ChatOptions { provider, model, effort, mode, pace, setup, cwd, account, .. } = options;
        self.check_account(account.as_deref().unwrap_or_default())?;
        self.check_choices(provider, model, effort, mode, pace, current.map(|m| m.mode.as_str()))?;
        let before = current.and_then(|meta| meta.setup.as_ref());
        match setup {
            None if before.is_some() => return Err("Phones cannot take a chat's limits away.".into()),
            // As with a new chat. What the PC allowed stays allowed.
            Some(setup) if before.is_none_or(|before| before.can.run != setup.can.run) => check_can(&setup.can)?,
            _ => {}
        }
        self.check_folder(cwd.as_deref().unwrap_or_default())
    }

    fn check_account(&self, id: &str) -> Result<(), String> {
        let known = known_account(&self.store.settings()?, id) == id;
        known.then_some(()).ok_or("There is no such account.".into())
    }

    /// Phones may only open folders that a chat or the default already uses.
    pub fn check_folder(&self, cwd: &str) -> Result<(), String> {
        let used = |folder: &Option<String>| folder.as_deref() == Some(cwd);
        if cwd.is_empty() || used(&self.store.settings()?.default_cwd) || self.store.list()?.iter().any(|m| used(&m.cwd)) {
            return Ok(());
        }
        Err("Phones can only use folders a chat has used before.".into())
    }

    /// Phones may only read files that a chat shows, by exactly the path it shows.
    pub fn check_file(&self, path: &str, shown: fn(&Value, &str) -> bool) -> Result<(), String> {
        if self.shows(&self.state.lock().unwrap(), path, shown)? {
            return Ok(());
        }
        Err("Phones can only open files from a chat.".into())
    }

    fn shows(&self, state: &State, path: &str, shown: fn(&Value, &str) -> bool) -> Result<bool, String> {
        let mut running = state.runs.values().flat_map(|run| &run.chat.messages);
        let mut queued = state.queues.values().flatten();
        Ok(running.any(|m| shown(m, path))
            || queued.any(|q| shown(&json!(q), path))
            || self.store.messages_with(path)?.iter().flatten().any(|m| shown(m, path)))
    }
}

/// What has to be said about a chat's setup along with this message: everything in a new session,
/// and later on only what was changed since it was last told.
fn news(chat: &Conversation, message: &str) -> Option<String> {
    let brief = |message: &str| chat.meta.setup.as_ref().and_then(|setup| setup.brief(message, chat.meta.mode == BYPASS));
    if chat.meta.session_id.is_none() {
        return brief(message);
    }
    let last = chat.messages.iter().rfind(|m| m["setup"].is_string()).or(chat.messages.first());
    let told = last.and_then(|m| m["setup"].as_str()).unwrap_or_default();
    // The goal is left out where it is the message itself, so the two are compared for the same message.
    let now = brief(&last.map(message_text).unwrap_or_default()).unwrap_or_default();
    let changed = told.strip_prefix(CHANGED).unwrap_or(told).trim_start() != now;
    changed.then(|| [Some(CHANGED.into()), brief(message)].into_iter().flatten().collect::<Vec<_>>().join("\n\n"))
}

/// An account that was removed counts as Claude Code's own.
fn known_account(settings: &Settings, id: &str) -> String {
    settings.accounts.iter().find(|account| account.id == id).map(|account| account.id.clone()).unwrap_or_default()
}

/// The account that chats without one of their own work as.
fn in_use(settings: &Settings) -> String {
    let free = |account: &&Account| account.id == settings.account && !account.only_assigned;
    settings.accounts.iter().find(free).map_or(OWN.into(), |account| account.id.clone())
}

fn user_message(Draft { text, attachments, by }: &Draft) -> Value {
    let parts = [json!({ "type": "text", "text": text.trim() })];
    let mut message = json!({ "id": random::<16>(), "role": "user", "parts": parts, "attachments": attachments });
    if let Some(by) = by {
        message["by"] = json!(by);
    }
    message
}

/// What was sent as this message.
fn draft_of(message: &Value) -> Draft {
    let attachments = message["attachments"].as_array().into_iter().flatten().filter_map(|path| path.as_str().map(String::from));
    Draft { text: message_text(message), attachments: attachments.collect(), by: None }
}

fn empty_reply(id: &str, started_at: i64) -> Value {
    json!({ "id": id, "role": "assistant", "parts": [], "startedAt": started_at })
}

/// What the provider is told for a message, and the pictures that go with it.
fn spoken(Draft { text, attachments, .. }: &Draft) -> (String, Vec<PathBuf>) {
    let list = attachments.iter().map(|path| format!("- {path}")).collect::<Vec<_>>().join("\n");
    let prompt = match (text.trim(), list.as_str()) {
        (text, "") => text.into(),
        ("", list) => format!("Attached:\n{list}"),
        (text, list) => format!("{text}\n\nAttached:\n{list}"),
    };
    (prompt, attachments.iter().filter(|path| is_image(path)).map(PathBuf::from).collect())
}

/// The message that was `spoken` as this text.
fn unspoken(text: &str) -> Draft {
    let (text, list) = match text.strip_prefix("Attached:\n") {
        Some(list) => ("", list),
        None => text.rsplit_once("\n\nAttached:\n").unwrap_or((text, "")),
    };
    let attachments = list.lines().filter_map(|line| line.strip_prefix("- ")).map(String::from).collect();
    Draft { text: text.into(), attachments, by: None }
}

/// Commands that never ask can do anything, just like the bypass mode phones may not pick.
fn check_can(can: &Can) -> Result<(), String> {
    if can.run == Leave::Yes {
        return Err("Running commands without asking can only be allowed on the PC.".into());
    }
    Ok(())
}

/// For parts of the app that work on chats by themselves, such as overnight mode.
#[allow(dead_code)]
impl Hub {
    /// Every chat, and whether it is working on a reply.
    pub fn chats(&self) -> Result<Vec<(ConversationMeta, bool)>, String> {
        let state = self.state.lock().unwrap();
        let running = |meta: ConversationMeta| {
            let running = state.runs.contains_key(&meta.id);
            (meta, running)
        };
        Ok(self.store.list()?.into_iter().map(running).collect())
    }

    /// Every event clients get, for the app's own use. `TurnEnded` carries the finished
    /// reply, and `PermissionRequest` arrives inside `TurnEvents`.
    pub fn listen(&self) -> UnboundedReceiver<ServerEvent> {
        let (sender, events) = unbounded_channel();
        self.state.lock().unwrap().links.push((Client::Host, Link::Host(sender)));
        events
    }

    pub fn broadcast(&self, event: ServerEvent) {
        self.state.lock().unwrap().emit(event);
    }

    pub fn overnight(&self) -> Result<&Arc<crate::overnight::Overnight>, String> {
        self.overnight.get().ok_or("Overnight mode is not ready yet.".into())
    }

    /// Tells everyone how the night stands, including clients that connect later.
    pub fn show_overnight(&self, night: Option<Value>) {
        let state = &mut *self.state.lock().unwrap();
        state.overnight = night.clone();
        state.emit(ServerEvent::Overnight { state: night });
    }

    pub fn show_usage(&self, account: &str, usage: Vec<UsageWindow>) {
        let state = &mut *self.state.lock().unwrap();
        if state.usage.get(account) != Some(&usage) {
            state.usage.insert(account.into(), usage.clone());
            state.emit(ServerEvent::Usage { account: account.into(), usage });
        }
    }

    /// Passes text to the reply being written, which reads it at its next step.
    pub fn note(&self, id: &str, text: &str) {
        if let Some(run) = self.state.lock().unwrap().runs.get(id) {
            let _ = run.notes.send(Note { id: None, text: text.into(), images: vec![] });
        }
    }

    pub fn set_pace(&self, id: &str, pace: &str) -> Result<(), String> {
        let mut cpu = None;
        self.change(id, |meta| {
            meta.pace = pace.into();
            cpu = meta.setup.as_ref().and_then(|setup| setup.cpu);
            Ok(())
        })?;
        pace::apply(&self.store.settings()?, Some((id, pace, cpu)));
        Ok(())
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::providers::{BackgroundJob, fake::{EDITED, FakeCloud, FakeProvider}};
    use crate::conversation::apply_event;
    use crate::setup::Loadout;
    use tokio::time::timeout;

    pub fn hub() -> Arc<Hub> {
        let images = std::env::temp_dir().join(format!("clankergui-test-{}", random::<8>()));
        let store = Store::open(Path::new(":memory:")).unwrap();
        Hub::new(store, ProviderRegistry(vec![Arc::new(FakeProvider)]), std::env::temp_dir(), images)
    }

    fn cloud_hub() -> (Arc<Hub>, Arc<FakeCloud>) {
        let cloud = Arc::new(FakeCloud::default());
        let images = std::env::temp_dir().join(format!("clankergui-test-{}", random::<8>()));
        let registry = ProviderRegistry(vec![Arc::new(FakeProvider), cloud.clone()]);
        (Hub::new(Store::open(Path::new(":memory:")).unwrap(), registry, std::env::temp_dir(), images), cloud)
    }

    pub fn options() -> ChatOptions {
        ChatOptions {
            provider: "fake".into(),
            model: usual(),
            effort: usual(),
            mode: "manual".into(),
            pace: "balanced".into(),
            setup: None,
            cwd: None,
            account: None,
            parent: None,
        }
    }

    fn draft(text: &str, attachments: &[&str]) -> Draft {
        Draft { text: text.into(), attachments: attachments.iter().map(|a| a.to_string()).collect(), by: None }
    }

    fn say(hub: &Arc<Hub>, text: &str, client: Client) {
        hub.send("c".into(), draft(text, &[]), Some(options()), client).unwrap();
    }

    fn phone(id: &str) -> Client {
        Client::Phone(id.into())
    }

    /// Every event up to and including the first that matches.
    pub async fn until(
        events: &mut UnboundedReceiver<ServerEvent>,
        matches: impl Fn(&ServerEvent) -> bool,
    ) -> Vec<ServerEvent> {
        let mut seen = vec![];
        while !seen.last().is_some_and(&matches) {
            let next = timeout(Duration::from_secs(5), events.recv()).await;
            seen.push(next.expect("the event should come").unwrap());
        }
        seen
    }

    fn asks(event: &ServerEvent) -> bool {
        matches!(event, ServerEvent::TurnEvents { events, .. }
            if events.iter().any(|e| matches!(e, ProviderEvent::PermissionRequest { .. })))
    }

    #[tokio::test]
    async fn queued_messages_run_in_order_and_clients_can_follow_along() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "ask first", Client::Desktop);
        say(&hub, "second", phone("p"));
        say(&hub, "not this", Client::Desktop);
        say(&hub, "third", Client::Desktop);
        let unwanted = hub.state.lock().unwrap().queues["c"][1].id.clone();
        assert_eq!(hub.remove_queued("c", &unwanted).unwrap().text, "not this");
        assert!(hub.remove_queued("c", &unwanted).is_none());
        let mut seen = until(&mut events, asks).await;
        let request = hub.state.lock().unwrap().runs["c"].state.permissions[0].clone();
        assert_eq!((&request["id"], request.get("type")), (&json!("p"), None));

        // A chat fetched now holds every batch up to its seq, and later batches complete it.
        let fetched = hub.conversation("c").unwrap();
        hub.answer("c", "p".into(), Decision::Allow, None, BTreeMap::new());
        for _ in 0..3 {
            seen.extend(until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await);
        }
        let (mut messages, mut late, mut last_seq) = (vec![], fetched.chat.messages.last().unwrap().clone(), 0);
        for event in seen {
            match event {
                ServerEvent::TurnStarted { user, reply, .. } => messages.extend(user.into_iter().chain([reply])),
                ServerEvent::TurnEvents { seq, events, .. } => {
                    assert_eq!(seq, last_seq + 1);
                    last_seq = seq;
                    events.iter().for_each(|e| apply_event(messages.last_mut().unwrap(), e));
                    if seq > fetched.seq && messages.len() == 2 {
                        events.iter().for_each(|e| apply_event(&mut late, e));
                    }
                }
                ServerEvent::TurnEnded { reply, .. } => assert_eq!(messages.last(), Some(&reply)),
                _ => {}
            }
        }
        assert_eq!(late, messages[1]);
        let texts: Vec<_> = messages.iter().map(message_text).collect();
        assert_eq!(texts, ["ask first", "ask first", "second", "second", "third", "third"]);
        let chat = hub.store.get("c").unwrap();
        assert_eq!(chat.messages, messages);
        assert_eq!((chat.meta.title.as_str(), chat.meta.session_id.as_deref()), ("ask first", Some("s1")));
        assert!(hub.state.lock().unwrap().queues.is_empty());
    }

    #[tokio::test]
    async fn a_turn_cut_short_returns_each_clients_queue() {
        for cut_by in ["stopping", "failing"] {
            let hub = hub();
            let mut events = hub.listen();
            say(&hub, "ask fail", Client::Desktop);
            until(&mut events, asks).await;
            let queue = |text, attachments, client| hub.send("c".into(), draft(text, attachments), None, client).unwrap();
            queue(" one ", &["a", "b"], Client::Desktop);
            queue("two", &[], phone("p"));
            queue("", &["b", "c"], Client::Desktop);
            queue("four", &[], Client::Desktop);
            queue("from the app", &[], Client::Host);
            match cut_by {
                "stopping" => hub.stop("c"),
                _ => hub.answer("c", "p".into(), Decision::Allow, None, BTreeMap::new()),
            }
            let seen = until(&mut events, |e| matches!(e, ServerEvent::Queue { items, .. } if items.is_empty())).await;
            let returned = seen.into_iter().filter_map(|event| match event {
                ServerEvent::QueueReturned { client, draft, .. } => Some((client, draft.text, draft.attachments.join(""))),
                _ => None,
            });
            let expected = [("desktop", "one\n\nfour", "abc"), ("p", "two", "")];
            let expected = expected.map(|(client, text, paths)| (client.into(), text.into(), paths.into()));
            assert_eq!(returned.collect::<Vec<_>>(), expected, "{cut_by}");

            // Neither was connected, so each gets its own when it comes back.
            let received = Arc::new(Mutex::new(vec![]));
            let channel = |name: &'static str| {
                let received = received.clone();
                Channel::new(move |body| {
                    received.lock().unwrap().push((name, body.deserialize::<Value>().unwrap()["type"].clone()));
                    Ok(())
                })
            };
            assert_eq!(hub.connect_desktop(channel("first")).unwrap().client, "desktop");
            assert_eq!(*received.lock().unwrap(), [("first", json!("queueReturned"))]);
            assert!(matches!(&hub.state.lock().unwrap().unclaimed[..], [(client, _)] if *client == phone("p")));

            // A reloaded window replaces the one before it.
            hub.connect_desktop(channel("second")).unwrap();
            hub.rename("c", "New".into()).await.unwrap();
            assert_eq!(received.lock().unwrap()[1..], [("second", json!("chat"))]);
        }
    }

    #[tokio::test]
    async fn a_refusal_can_say_what_to_do_instead() {
        let long = "é".repeat(MAX_REASON + 5);
        for (decision, message, heard) in [
            (Decision::Deny, Some("use npm".to_string()), Some("use npm")),
            (Decision::Deny, Some(long.clone()), Some(&long["é".len() * 5..])),
            (Decision::Deny, Some(" ".into()), None),
            (Decision::Allow, Some("use npm".into()), None),
        ] {
            let hub = hub();
            let mut events = hub.listen();
            say(&hub, "ask", Client::Desktop);
            until(&mut events, asks).await;
            hub.answer("c", "p".into(), decision, message, BTreeMap::new());
            until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
            let reply = message_text(&hub.store.get("c").unwrap().messages[1]);
            assert_eq!(reply, format!("ask{}", heard.unwrap_or_default()));
        }
    }

    #[tokio::test]
    async fn the_list_stays_as_it_was_arranged_without_what_is_gone() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "hi", Client::Desktop);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        let arrange = |value: Value| hub.arrange(serde_json::from_value(value).unwrap());
        let folder = json!({ "id": "f", "name": " Games ", "tint": null });
        arrange(json!({ "folders": [folder], "order": ["gone", "c", "c"], "places": { "c": "f", "gone": "f" } })).unwrap();
        let kept = json!({ "folders": [{ "id": "f", "name": "Games", "tint": null }], "order": ["c"], "places": { "c": "f" } });
        assert_eq!(json!(hub.store.arrangement().unwrap()), kept);
        let heard = until(&mut events, |e| matches!(e, ServerEvent::Arrangement { .. })).await;
        assert_eq!(json!(heard.last())["arrangement"], kept);

        assert!(arrange(json!({ "folders": [{ "id": "f", "name": " ", "tint": 1 }] })).is_err());
        assert_eq!(json!(hub.store.arrangement().unwrap()), kept);
        // Without its folder a chat is back in the list.
        arrange(json!({ "order": ["c"], "places": { "c": "f" } })).unwrap();
        assert!(hub.store.arrangement().unwrap().places.is_empty());
    }

    #[tokio::test]
    async fn an_edited_message_takes_the_chat_back_to_it() {
        let hub = hub();
        let mut events = hub.listen();
        let ended = |e: &ServerEvent| matches!(e, ServerEvent::TurnEnded { .. });
        for text in ["one", "two", "three"] {
            say(&hub, text, Client::Desktop);
            until(&mut events, ended).await;
        }
        let texts = |id: &str| hub.store.get(id).unwrap().messages.iter().map(message_text).collect::<Vec<_>>();
        let id_of = |at: usize| hub.store.get("c").unwrap().messages[at]["id"].as_str().unwrap().to_string();
        let edit = async |message: &str, text: &str| hub.edit("c", message, draft(text, &[]), false, Client::Desktop).await;

        // Only the answer to the last message goes, so nothing is kept of it.
        edit(&id_of(4), "drei").await.unwrap();
        until(&mut events, ended).await;
        assert_eq!(texts("c"), ["one", "one", "two", "two", "drei", "drei"]);
        assert_eq!(hub.store.list().unwrap().len(), 1);

        // A reply being written stops for it, and the chat as it was is kept.
        say(&hub, "wait", Client::Desktop);
        let second = id_of(2);
        edit(&second, "zwei").await.unwrap();
        let seen = until(&mut events, |e| ended(e) && matches!(e, ServerEvent::TurnEnded { reply, .. } if message_text(reply) == "zwei")).await;
        assert_eq!(texts("c"), ["one", "one", "zwei", "zwei"]);
        let old = hub.store.list().unwrap().into_iter().find(|meta| meta.id != "c").unwrap();
        assert_eq!((old.title.as_str(), old.archived_at.is_some(), old.session_id.as_deref()), ("one (before the edit)", true, Some("s1")));
        assert_eq!(texts(&old.id), ["one", "one", "two", "two", "drei", "drei", "wait", "wait"]);
        // Whoever has the chat open hears that what they have is old before the new turn begins.
        let news: Vec<_> = seen.iter().map(|event| json!(event)["type"].as_str().unwrap().to_string()).collect();
        assert!(news.windows(2).any(|two| two == ["chat", "turnStarted"]), "{news:?}");

        assert!(edit(&second, "again").await.is_err());
        assert!(edit(&id_of(1), "not mine").await.is_err());
        assert!(edit(&id_of(0), " ").await.is_err());
        assert!(hub.edit("c", &id_of(0), draft("files", &[]), true, Client::Desktop).await.is_err());
        assert_eq!(texts("c").len(), 4);
        edit(&id_of(0), "eins").await.unwrap();
        until(&mut events, ended).await;
        assert_eq!(texts("c"), ["eins", "eins"]);
        hub.archive("c", true).await.unwrap();
        assert!(edit(&id_of(0), "late").await.is_err());
    }

    #[tokio::test]
    async fn pictures_stay_for_as_long_as_one_half_of_a_chat_that_was_taken_back() {
        let hub = hub();
        let mut events = hub.listen();
        fs::create_dir_all(&hub.images).unwrap();
        let picture = hub.save_image(&[0x89, b'P', b'N', b'G', 1]).unwrap();
        let path = picture.display().to_string();
        hub.send("c".into(), draft("look", &[&path]), Some(options()), Client::Desktop).unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        for text in ["two", "three"] {
            say(&hub, text, Client::Desktop);
            until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        }
        let second = hub.store.get("c").unwrap().messages[2]["id"].as_str().unwrap().to_string();
        hub.edit("c", &second, draft("zwei", &[]), false, Client::Desktop).await.unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        let old = hub.store.list().unwrap().into_iter().find(|meta| meta.id != "c").unwrap();
        hub.delete(&old.id).await.unwrap();
        assert!(picture.exists());
        hub.delete("c").await.unwrap();
        assert!(!picture.exists());
        fs::remove_dir_all(&hub.images).unwrap();
    }

    #[tokio::test]
    async fn nothing_follows_the_deletion_of_a_running_chat() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "wait", Client::Desktop);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEvents { .. })).await;
        hub.delete("c").await.unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::ChatDeleted { .. })).await;
        tokio::time::sleep(FLUSH_EVERY * 4).await;
        assert!(events.try_recv().is_err());
        assert!(hub.store.find("c").unwrap().is_none());
    }

    #[tokio::test]
    async fn an_archived_chat_rests_with_its_lanes_until_it_is_brought_back() {
        let hub = hub();
        let mut events = hub.listen();
        let ended = |id: &'static str| move |e: &ServerEvent| matches!(e, ServerEvent::TurnEnded { meta, .. } if meta.id == id);
        let lane = || ChatOptions { parent: Some("c".into()), ..options() };
        say(&hub, "Hi", Client::Desktop);
        until(&mut events, ended("c")).await;
        hub.send("old".into(), draft("Hi", &[]), Some(lane()), Client::Desktop).unwrap();
        until(&mut events, ended("old")).await;
        hub.archive("old", true).await.unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
        hub.send("busy".into(), draft("wait", &[]), Some(lane()), Client::Desktop).unwrap();

        hub.archive("c", true).await.unwrap();
        let seen = until(&mut events, ended("busy")).await;
        assert!(matches!(seen.last(), Some(ServerEvent::TurnEnded { reply, .. }) if reply["summary"]["stopped"] == true), "its work ends");
        let archived = || ["c", "old", "busy"].map(|id| hub.is_archived(id));
        assert_eq!(archived(), [true; 3]);
        assert!(hub.send("c".into(), draft("Hi", &[]), None, Client::Desktop).is_err());

        // The one that was put away before stays where it is.
        hub.archive("c", false).await.unwrap();
        assert_eq!(archived(), [false, true, false]);
        say(&hub, "Hi", Client::Desktop);
        until(&mut events, ended("c")).await;
    }

    #[tokio::test]
    async fn turns_from_outside_run_like_any_other() {
        let hub = hub();
        assert!(hub.outside_turn("c", None).is_none());
        let mut events = hub.listen();
        say(&hub, "hi", Client::Desktop);
        assert!(hub.outside_turn("c", None).is_none());
        let ended = |e: &ServerEvent| matches!(e, ServerEvent::TurnEnded { .. });
        until(&mut events, ended).await;

        let (sink, control) = hub.outside_turn("c", Some("from my phone".into())).unwrap();
        say(&hub, "next", Client::Desktop);
        sink(ProviderEvent::TextDelta { text: "ok".into(), parent_id: None });
        hub.state.lock().unwrap().set_remote_link("c", Some("https://claude.ai/x".into()));
        sink(ProviderEvent::Done { summary: TurnSummary::default() });
        let seen = until(&mut events, ended).await;
        assert!(seen.iter().any(|e| matches!(e, ServerEvent::RemoteLink { url: Some(_), .. })));
        assert_eq!(hub.state.lock().unwrap().remote_links["c"], "https://claude.ai/x");
        until(&mut events, ended).await;

        let (sink, _) = hub.outside_turn("c", None).unwrap();
        drop((sink, control));
        until(&mut events, ended).await;
        let messages = hub.store.get("c").unwrap().messages;
        let texts: Vec<_> = messages.iter().map(message_text).collect();
        assert_eq!(texts, ["hi", "hi", "from my phone", "ok", "next", "next", ""]);
        assert!(messages[6]["error"].is_string());
    }

    #[tokio::test]
    async fn options_and_history_carry_over() {
        let hub = hub();
        let mut events = hub.listen();
        hub.send("c".into(), draft("look", &["C:\\a.txt", "C:\\b.PNG"]), Some(options()), Client::Desktop).unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        let chat = hub.store.get("c").unwrap();
        assert_eq!(message_text(&chat.messages[1]), "look\n\nAttached:\n- C:\\a.txt\n- C:\\b.PNG");
        hub.set_options("c", ChatOptions { pace: "quiet".into(), ..options() }, &Client::Desktop).unwrap();
        assert_eq!(hub.store.get("c").unwrap().meta.session_id.as_deref(), Some("s1"));
        hub.set_options("c", ChatOptions { provider: "other".into(), ..options() }, &Client::Desktop).unwrap();
        assert_eq!(hub.store.get("c").unwrap().meta.session_id, None);
    }

    #[tokio::test]
    async fn a_setup_is_told_once_and_phones_cannot_loosen_it() {
        let hub = hub();
        let mut events = hub.listen();
        let with = |run, publish| {
            let can = Can { run, publish, ..Default::default() };
            ChatOptions { setup: Some(ChatSetup { note: "n".into(), can, ..Default::default() }), ..options() }
        };
        let careful = with(Leave::Ask, Leave::No);
        hub.send("c".into(), draft("one", &[]), Some(careful.clone()), phone("p")).unwrap();
        hub.send("c".into(), draft("two", &[]), None, Client::Desktop).unwrap();
        for _ in 0..2 {
            until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        }
        let messages = hub.store.get("c").unwrap().messages;
        assert!(messages[0]["setup"].as_str().unwrap().starts_with("Good to know: n"));
        assert_eq!((messages[2].get("setup"), message_text(&messages[2])), (None, "two".into()));

        // A phone may change what it could have chosen itself, and nothing the PC let loose comes back.
        assert!(hub.set_options("c", with(Leave::Ask, Leave::Ask), &phone("p")).is_ok());
        for looser in [options(), with(Leave::Yes, Leave::No)] {
            assert!(hub.set_options("c", looser, &phone("p")).is_err());
        }
        let loose = with(Leave::Yes, Leave::No);
        hub.set_options("c", loose.clone(), &Client::Desktop).unwrap();
        assert!(hub.set_options("c", loose.clone(), &phone("p")).is_ok());
        assert!(hub.set_options("c", with(Leave::Ask, Leave::No), &phone("p")).is_ok());
        assert!(hub.set_options("c", loose, &phone("p")).is_err());
        let start = |client| hub.send("d".into(), draft("hi", &[]), Some(with(Leave::Yes, Leave::No)), client);
        assert!(start(phone("p")).is_err() && start(Client::Desktop).is_ok());

        let loadout = |id: &str, name: &str, options: ChatOptions, cwd: Option<&str>| {
            let (setup, cwd) = (options.setup.unwrap(), cwd.map(String::from));
            Loadout { id: id.into(), name: name.into(), cwd, pace: "quiet".into(), model: usual(), effort: usual(), setup }
        };
        let save = |loadouts: &[Loadout], client: Client| {
            hub.save_settings(Settings { loadouts: loadouts.to_vec(), provider: "fake".into(), ..Default::default() }, &client)
        };
        let free = loadout("1", "Free", with(Leave::Yes, Leave::Yes), Some("C:\\pc"));
        save(std::slice::from_ref(&free), Client::Desktop).unwrap();
        let renamed = Loadout { name: "New".into(), ..free.clone() };
        save(&[renamed, loadout("2", "Mine", careful.clone(), None)], phone("p")).unwrap();
        assert_eq!(hub.store.settings().unwrap().loadouts.len(), 2);
        for refused in [loadout("3", "x", with(Leave::Yes, Leave::No), None), loadout("1", "x", careful, Some("C:\\"))] {
            assert!(save(&[refused], phone("p")).is_err());
        }
    }

    #[tokio::test]
    async fn a_setup_is_told_again_once_it_has_changed() {
        let hub = hub();
        let mut events = hub.listen();
        let with = |goal: &str, note: &str| {
            let can = Can { publish: Leave::Yes, ..Default::default() };
            ChatOptions { setup: Some(ChatSetup { goal: goal.into(), note: note.into(), can, ..Default::default() }), ..options() }
        };
        let mut say = async |text: &str, change: Option<ChatOptions>| {
            if let Some(options) = change {
                hub.set_options("c", options, &Client::Desktop).unwrap();
            }
            hub.send("c".into(), draft(text, &[]), Some(with("Build it", "")), Client::Desktop).unwrap();
            until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
            let messages = hub.store.get("c").unwrap().messages;
            messages[messages.len() - 2]["setup"].as_str().map(String::from)
        };
        // The goal is the message itself, so there is nothing more to say.
        assert_eq!(say("Build it", None).await, None);
        assert_eq!(say("Go on", None).await, None);
        let changed = |rest: &str| Some(format!("{CHANGED}{rest}"));
        assert_eq!(say("Go on", Some(with("Build it", "In red"))).await, changed("\n\nGoal: Build it\n\nGood to know: In red"));
        assert_eq!(say("Go on", None).await, None);
        assert_eq!(say("Build it bigger", Some(with("Build it", "In blue"))).await, changed("\n\nGood to know: In blue"));
        assert_eq!(say("Go on", None).await, None);
        assert_eq!(say("Go on", Some(with("", ""))).await, changed(""));
        assert_eq!(say("Go on", None).await, None);
    }

    #[tokio::test]
    async fn a_chat_works_as_its_own_account_or_the_one_in_use() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "hi", Client::Desktop);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        let account = |hub: &Hub| hub.request(&hub.state.lock().unwrap(), &hub.store.get("c").unwrap().meta).account;
        assert_eq!((account(&hub), hub.account()), (OWN.into(), OWN.into()));
        let work = hub.add_account(" Work ").unwrap();
        assert_eq!(hub.store.settings().unwrap().accounts, [Account { id: work.clone(), name: "Work".into(), ..Default::default() }]);

        // A phone can change over, but only to an account that is there.
        let using = |account: &str| Settings { account: account.into(), provider: "fake".into(), ..hub.store.settings().unwrap() };
        hub.save_settings(using(OWN), &Client::Desktop).unwrap();
        hub.save_settings(using(&work), &phone("p")).unwrap();
        assert_eq!((account(&hub), hub.account_of("c")), (work.clone(), work.clone()));
        assert!(hub.save_settings(using("gone"), &phone("p")).is_err());
        let with = |account: &str| ChatOptions { account: Some(account.into()), ..options() };
        hub.set_options("c", with(OWN), &phone("p")).unwrap();
        assert_eq!((account(&hub), hub.account()), (OWN.into(), work.clone()));
        assert!(hub.set_options("c", with("gone"), &phone("p")).is_err());
        hub.set_options("c", with(&work), &Client::Desktop).unwrap();

        // What runs in the background goes on as it was, and the chat moves once that is done.
        let job = BackgroundJob { id: "j".into(), kind: "local_bash".into(), description: "Server".into(), started_at: 0 };
        let mut background = Background { jobs: vec![job], ..Default::default() };
        hub.state.lock().unwrap().set_background(&hub.store, "c", background.clone());
        assert_eq!((account(&hub), hub.account_of("c")), (OWN.into(), OWN.into()));
        background.jobs.clear();
        hub.state.lock().unwrap().set_background(&hub.store, "c", background);
        assert_eq!(account(&hub), work);

        // Kept for what is given to it, it cannot be the one in use, not even by mistake.
        let mut kept = using(&work);
        kept.accounts[0].only_assigned = true;
        for client in [Client::Desktop, phone("p")] {
            hub.save_settings(kept.clone(), &client).unwrap();
            assert_eq!((account(&hub), hub.account()), (work.clone(), OWN.into()));
        }
        hub.set_options("c", options(), &Client::Desktop).unwrap();
        assert_eq!(account(&hub), OWN);
        hub.set_options("c", with(&work), &Client::Desktop).unwrap();

        // Once it is removed, nothing uses it any more. There is no Claude here to sign it out with.
        let _ = hub.remove_account(&work).await;
        assert_eq!((account(&hub), hub.account(), hub.store.get("c").unwrap().meta.account), (OWN.into(), OWN.into(), None));
        assert!(hub.remove_account(OWN).await.is_err());
    }

    #[tokio::test]
    async fn everyone_hears_what_goes_on_in_the_background() {
        use crate::providers::Schedule;
        let hub = hub();
        let mut events = hub.listen();
        let schedule = Schedule {
            id: "s".into(),
            cron: "7 9 * * *".into(),
            text: "Every day at 9:07 AM".into(),
            prompt: "Check the oven".into(),
            recurring: true,
            next_at: Some(5),
        };
        let background = Background { schedules: vec![schedule], ..Default::default() };
        hub.state.lock().unwrap().set_background(&hub.store, "c", background.clone());
        until(&mut events, |e| matches!(e, ServerEvent::Background { id, background: b } if id == "c" && *b == background)).await;
        let snapshot = json!(hub.connect_desktop(Channel::new(|_| Ok(()))).unwrap());
        assert_eq!(snapshot["background"]["c"]["schedules"][0]["nextAt"], 5);
        // After a restart it is still known, and waits for the chat to go on.
        hub.state.lock().unwrap().background.clear();
        hub.pick_up("1").await;
        assert!(hub.state.lock().unwrap().background["c"].asleep);
        hub.state.lock().unwrap().set_background(&hub.store, "c", Background::default());
        assert!(hub.state.lock().unwrap().background.is_empty() && hub.store.schedules().unwrap().is_empty());
        assert!(hub.stop_job("c", "x").await.is_err());
    }

    #[tokio::test]
    async fn a_chat_can_have_an_icon_of_its_own() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "hi", Client::Desktop);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { .. })).await;
        hub.set_icon("c", Some("rocket".into()), Some(4)).unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::Chat { meta } if meta.tint == Some(4))).await;
        assert_eq!(hub.store.get("c").unwrap().meta.icon.as_deref(), Some("rocket"));
        for odd in ["", "<b>"].into_iter().map(String::from).chain(["x".repeat(MAX_ICON + 1)]).skip(1) {
            assert!(hub.set_icon("c", Some(odd), None).is_err());
        }
        hub.set_icon("c", None, None).unwrap();
        assert_eq!(hub.store.get("c").unwrap().meta.tint, None);
    }

    #[tokio::test]
    async fn files_in_a_running_chat_count_before_they_are_saved() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "edit ask", Client::Desktop);
        until(&mut events, asks).await;
        assert!(hub.store.messages_with(EDITED).unwrap().is_empty());
        assert!(hub.check_file(EDITED, crate::conversation::has_change).is_ok());
        assert!(hub.check_file(EDITED, has_attachment).is_err());
        assert!(hub.check_file(&EDITED.to_lowercase(), crate::conversation::has_change).is_err());
    }
    fn past(key: &str, transcript: PathBuf) -> Past {
        Past {
            key: key.into(),
            session_id: format!("session of {key}"),
            transcript,
            title: "Boats".into(),
            cwd: None,
            updated_at: 5,
            model: "claude-opus-5-6".into(),
            effort: "xhigh".into(),
            mode: BYPASS.into(),
            archived: false,
            pinned: false,
        }
    }

    #[tokio::test]
    async fn chats_from_other_apps_are_followed_until_they_go_on_here() {
        use crate::providers::claude_past::tests::short_chat;
        let hub = hub();
        let boats = past("a", short_chat("Sail"));
        hub.follow_past(vec![boats.clone()]).unwrap();
        let chats = hub.store.list().unwrap();
        let ConversationMeta { id, effort, mode, .. } = chats[0].clone();
        assert_eq!((effort.as_str(), mode.as_str()), ("xhigh", "manual"), "never asking is not taken over");

        // Its messages arrive as it is opened, and again once there are more.
        let said = |hub: &Hub| message_text(&hub.conversation(&id).unwrap().chat.messages[0]);
        assert_eq!(said(&hub), "Sail");
        fs::copy(short_chat("Sail further"), &boats.transcript).unwrap();
        assert_eq!(said(&hub), "Sail further");

        // A new name over there wins, but looking again does not undo one given here.
        hub.rename(&id, "Mine".into()).await.unwrap();
        hub.follow_past(vec![Past { updated_at: 6, ..boats.clone() }]).unwrap();
        let title = |hub: &Hub| hub.store.list().unwrap()[0].title.clone();
        assert_eq!(title(&hub), "Mine");
        hub.follow_past(vec![Past { updated_at: 7, title: "Ships".into(), ..boats.clone() }]).unwrap();
        assert_eq!(title(&hub), "Ships");

        // The same goes for a pin.
        let pinned = |hub: &Hub| hub.store.list().unwrap()[0].pinned;
        hub.pin(&id, true).await.unwrap();
        hub.follow_past(vec![Past { updated_at: 7, title: "Ships".into(), ..boats.clone() }]).unwrap();
        assert!(pinned(&hub));
        for now in [true, false] {
            hub.follow_past(vec![Past { updated_at: 7, title: "Ships".into(), pinned: now, ..boats.clone() }]).unwrap();
            assert_eq!(pinned(&hub), now);
        }

        // Going on works on a copy until the chat has a session of its own.
        let meta = |hub: &Hub| hub.store.list().unwrap()[0].clone();
        let resume = |hub: &Hub| hub.request(&hub.state.lock().unwrap(), &meta(hub)).resume;
        assert!(matches!(resume(&hub), Some(Resume::Copy(_))));
        hub.send(id.clone(), draft("Go on", &[]), None, Client::Desktop).unwrap();
        let resume = |hub: &Hub| hub.request(&hub.state.lock().unwrap(), &meta(hub)).resume;
        assert!(matches!(resume(&hub), Some(Resume::Copy(_))));
        hub.store.save_meta(&ConversationMeta { session_id: Some("own".into()), ..meta(&hub) }).unwrap();
        assert!(matches!(resume(&hub), Some(Resume::Own(id)) if id == "own"));
        hub.follow_past(vec![Past { updated_at: 9, title: "Theirs".into(), ..boats.clone() }]).unwrap();
        assert_eq!((title(&hub), hub.store.list().unwrap().len()), ("Ships".into(), 1));
        // Pins still come over once it goes on here.
        hub.follow_past(vec![Past { pinned: true, ..boats.clone() }]).unwrap();
        assert!(pinned(&hub) && title(&hub) == "Ships");

        // Deleted here, it does not come back.
        hub.delete(&id).await.unwrap();
        let other = past("c", short_chat("Row"));
        hub.follow_past(vec![boats, other.clone()]).unwrap();
        assert_eq!(meta(&hub).session_id.as_deref(), Some("session of c"));

        // Archived over there it is put away here, and what is done about that here stays.
        let archived = |now: bool| {
            hub.follow_past(vec![Past { archived: now, ..other.clone() }]).unwrap();
            meta(&hub).archived_at
        };
        assert_eq!(archived(true), Some(5));
        hub.archive(&meta(&hub).id, false).await.unwrap();
        assert_eq!(archived(true), None);
        assert_eq!((archived(false), archived(true)), (None, Some(5)));
    }

    #[tokio::test]
    async fn chats_in_the_cloud_come_and_go_as_they_do_over_there() {
        let (hub, cloud) = cloud_hub();
        let mut events = hub.listen();
        let ended = |e: &ServerEvent| matches!(e, ServerEvent::TurnEnded { .. });
        cloud.change(|chats| {
            chats.insert("one".into(), (CloudStatus::Idle, 5, vec!["Hello"]));
            chats.insert("two".into(), (CloudStatus::Idle, 6, vec!["Bye"]));
        });
        hub.look_in_cloud(Duration::ZERO).await;
        let list = |hub: &Hub| hub.store.list().unwrap().into_iter().map(|chat| (chat.id, chat.title)).collect::<Vec<_>>();
        assert_eq!(list(&hub), [("two".into(), "Chat two".into()), ("one".into(), "Chat one".into())]);
        assert_eq!(hub.store.get("one").unwrap().meta.account.as_deref(), Some(OWN));

        // It is read as it is opened. Later on what is known shows at once, and what is new follows.
        let texts = |chat: &Conversation| chat.messages.iter().map(message_text).collect::<Vec<_>>();
        assert_eq!(texts(&hub.open("one").await.unwrap().chat), ["Hello"]);
        cloud.change(|chats| {
            chats.insert("one".into(), (CloudStatus::Working, 7, vec!["Hello", "Working"]));
        });
        hub.state.lock().unwrap().cloud_read.get_mut("one").unwrap().0 -= JUST_READ;
        until(&mut events, |e| matches!(e, ServerEvent::Cloud { id, .. } if id == "one")).await;
        assert_eq!(texts(&hub.open("one").await.unwrap().chat), ["Hello"]);
        let seen = until(&mut events, ended).await;
        assert!(seen.iter().any(|e| matches!(e, ServerEvent::Cloud { chat, .. } if chat.status == CloudStatus::Working)));
        assert!(seen.iter().any(|e| matches!(e, ServerEvent::TurnStarted { user: None, .. })), "work under way is followed");
        // Then it is read once more, as one.
        until(&mut events, |e| matches!(e, ServerEvent::Chat { meta } if meta.id == "one")).await;
        assert_eq!(texts(&hub.store.get("one").unwrap()), ["Hello", "Working, followed"]);

        hub.send("one".into(), draft("Go", &[]), None, Client::Desktop).unwrap();
        assert!(hub.send("one".into(), draft("Go", &["C:\\a.txt"]), None, Client::Desktop).is_err());
        until(&mut events, ended).await;
        assert_eq!(texts(&hub.store.get("one").unwrap())[2..], ["Go", "Go"]);

        // A file it handed over is fetched once, and shows if it is a picture.
        let sent = |id: &str| json!({ "type": "tool", "id": id, "files": [{ "name": format!("{id}.png"), "path": "/tmp/x", "size": 3, "id": id }] });
        let mut chat = hub.store.get("one").unwrap();
        chat.messages.push(json!({ "id": "files", "role": "assistant", "parts": [sent("face"), sent("lost")] }));
        hub.store.save(&chat).unwrap();
        fs::create_dir_all(&hub.images).unwrap();
        let ids = ["face", "lost", "of another chat"].map(String::from);
        assert!(hub.media("one", Which::Shown).unwrap().is_empty());
        for _ in 0..2 {
            let places = hub.fetch_files("one", &ids[..1], SaveIn::Chat).await.unwrap();
            assert_eq!(places["face"].parent(), Some(&*hub.images));
        }
        assert!(hub.fetch_files("one", &ids, SaveIn::Chat).await.unwrap().keys().eq(["face"]));
        let face = hub.store.fetched(&ids).unwrap()["face"].clone();
        assert_eq!(hub.media("one", Which::Shown).unwrap()["files"][0].path, face.to_string_lossy());
        assert!(hub.check_sent(&face.to_string_lossy()).is_ok() && hub.check_sent("/tmp/x").is_ok() && hub.check_sent("C:\\secret").is_err());

        // Names and pins are changed over there first, and one that is put away or gone leaves the list.
        hub.rename("one", "Mine".into()).await.unwrap();
        hub.pin("one", true).await.unwrap();
        for archived in [true, false] {
            hub.archive("one", archived).await.unwrap();
            hub.look_in_cloud(Duration::ZERO).await;
            assert_eq!(hub.is_archived("one"), archived);
        }
        let heard = ["fetched face", "fetched lost", "one: called Mine", "one: pinned true", "one: archived true", "one: archived false"];
        assert_eq!(*cloud.heard.lock().unwrap(), heard);
        assert!(hub.delete("one").await.is_err());
        cloud.change(|chats| {
            chats.remove("one");
        });
        hub.look_in_cloud(Duration::ZERO).await;
        assert_eq!(list(&hub).len(), 1);
        assert!(!face.exists(), "it goes along with its chat");
        cloud.change(|chats| chats.clear());
        hub.look_in_cloud(Duration::from_secs(60)).await;
        assert_eq!(list(&hub).len(), 1, "not again so soon");
        hub.look_in_cloud(Duration::ZERO).await;
        assert!(list(&hub).is_empty());
    }

    #[tokio::test]
    async fn lanes_in_the_cloud_know_their_main_chat() {
        let (hub, cloud) = cloud_hub();
        for id in ["one", "one-lane"] {
            cloud.change(|chats| _ = chats.insert(id.into(), (CloudStatus::Idle, 5, vec![])));
        }
        hub.look_in_cloud(Duration::ZERO).await;
        let parent = |id: &str| hub.store.get(id).unwrap().meta.parent;
        assert_eq!((parent("one"), parent("one-lane").as_deref()), (None, Some("one")));
    }

    #[tokio::test]
    async fn a_queued_message_can_join_the_reply_being_written() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "wait", Client::Desktop);
        for text in ["one", "/two", "enough"] {
            say(&hub, text, Client::Desktop);
        }
        let queue = |hub: &Hub| hub.state.lock().unwrap().queues.get("c").cloned().unwrap_or_default();
        let ids: Vec<String> = queue(&hub).into_iter().map(|m| m.id).collect();
        // Commands have to wait for their turn.
        hub.send_now("c", &ids[1]);
        assert!(queue(&hub).iter().all(|m| !m.sending));
        hub.send_now("c", &ids[0]);
        hub.remove_queued("c", &ids[0]);
        until(&mut events, |e| matches!(e, ServerEvent::TurnStarted { user: Some(user), .. } if user["parts"][0]["text"] == "one")).await;
        assert_eq!(queue(&hub).len(), 2);
        assert!(hub.chats().unwrap()[0].1);

        // A mode picked meanwhile reaches the reply too.
        hub.set_options("c", ChatOptions { mode: "acceptEdits".into(), ..options() }, &Client::Desktop).unwrap();
        until(&mut events, |e| matches!(e, ServerEvent::TurnEvents { events, .. } if events.iter().any(|e| matches!(e, ProviderEvent::ModeChanged { mode } if mode == "acceptEdits")))).await;

        hub.send_now("c", &ids[2]);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { reply, .. } if message_text(reply) == "/two")).await;
        let texts: Vec<String> = hub.store.get("c").unwrap().messages.iter().map(message_text).collect();
        assert_eq!(texts, ["wait", "wait", "one", "one", "enough", "enough", "/two", "/two"]);
    }
    #[test]
    fn a_message_is_known_again_by_what_was_said() {
        for (text, attachments) in [("Fix it", vec![]), ("", vec!["C:\\a.png"]), ("Look\n\nplease", vec!["C:\\my work\\a.png", "C:\\b"])] {
            let draft = draft(text, &attachments);
            let again = unspoken(&spoken(&draft).0);
            assert_eq!((again.text, again.attachments), (draft.text, draft.attachments));
        }
    }

    #[tokio::test]
    async fn a_turn_goes_on_after_the_app_was_closed() {
        let hub = hub();
        let mut events = hub.listen();
        say(&hub, "wait", Client::Desktop);
        say(&hub, "next", Client::Desktop);
        until(&mut events, |e| matches!(e, ServerEvent::TurnEvents { .. })).await;
        hub.save_running();
        let turn = {
            let state = hub.state.lock().unwrap();
            Turn { id: state.runs["c"].turn.clone(), started_at: state.runs["c"].state.started_at }
        };

        // The app comes back with only what it saved.
        let mut saved = hub.store.get("c").unwrap();
        saved.messages.push(json!({ "id": "later", "role": "user", "parts": [] }));
        let settings = hub.store.closing::<Closing>();
        let hub = self::hub();
        hub.store.save(&saved).unwrap();
        hub.store.save_closing(&settings).unwrap();
        let mut events = hub.listen();
        assert!(hub.resume_turn("c", &Turn { id: "other".into(), started_at: 0 }).is_none());
        let (sink, control) = hub.resume_turn("c", &turn).unwrap();
        assert_eq!(control.turn, turn);
        assert!(hub.resume_turn("c", &turn).is_none(), "only once");
        hub.pick_up("1").await;
        assert_eq!(hub.state.lock().unwrap().queues["c"].len(), 1);

        // All of it comes again, with a message that was sent in between and has left the queue.
        let text = |text: &str| ProviderEvent::TextDelta { text: text.into(), parent_id: None };
        sink(text("From the start"));
        sink(ProviderEvent::Heard { id: "gone".into(), text: "And this\n\nAttached:\n- C:\\a.png".into() });
        sink(text("Both"));
        sink(ProviderEvent::Done { summary: TurnSummary::default() });
        until(&mut events, |e| matches!(e, ServerEvent::TurnEnded { reply, .. } if message_text(reply) == "next")).await;
        let messages = hub.store.get("c").unwrap().messages;
        let texts: Vec<String> = messages.iter().map(message_text).collect();
        assert_eq!(texts, ["wait", "From the start", "And this", "Both", "next", "next"]);
        assert_eq!((&messages[1]["id"], &messages[2]["attachments"]), (&json!(turn.id), &json!(["C:\\a.png"])));
        // Without a turn to go on with, what was queued goes back to whoever wrote it.
        let hub = self::hub();
        hub.store.save_closing(&settings).unwrap();
        hub.pick_up("1").await;
        assert_eq!(hub.state.lock().unwrap().unclaimed.len(), 1);
    }
}
