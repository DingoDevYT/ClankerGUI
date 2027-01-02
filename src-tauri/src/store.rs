use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::Mutex,
};

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;

use crate::{
    accounts::{Account, OWN},
    pace::{DEFAULT_TOTAL_CPU, Paces},
    providers::Schedule,
    setup::{ChatSetup, Loadout, usual},
};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub theme: String,
    /// What to call the owner.
    pub name: String,
    pub claude_path: Option<String>,
    pub default_cwd: Option<String>,
    pub provider: String,
    pub model: String,
    pub effort: String,
    pub mode: String,
    pub pace: String,
    /// Make every chat controllable from the Claude app.
    pub remote_control: bool,
    /// The owner's standing instructions, added to every chat.
    pub house_prompt: String,
    pub paces: Paces,
    /// The most all chats together may use of the processor, in percent.
    pub total_cpu: u32,
    pub loadouts: Vec<Loadout>,
    /// Skills picked for chats, latest first.
    pub recent_skills: Vec<String>,
    /// Accounts besides the one Claude Code is signed in to by itself, and what that one is called.
    pub accounts: Vec<Account>,
    pub own_account: String,
    /// A small picture of it, as a `data:` address.
    pub own_picture: Option<String>,
    /// The account chats work as that have none of their own.
    pub account: String,
    /// How the plan's usage shows in the sidebar, and which window of it; None goes by the style,
    /// and by whichever window is fuller.
    pub usage_look: Option<String>,
    pub usage_window: Option<String>,
    /// The look of the whole app, and of projects that have their own, by folder in lower case.
    pub style: String,
    pub project_styles: BTreeMap<String, String>,
    /// What the owner lets each style's add-ons do, by style and then by file.
    pub style_grants: BTreeMap<String, BTreeMap<String, Vec<String>>>,
    /// Goes up when a style in use changes, so every screen loads it again.
    pub style_revision: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "dark".into(),
            name: String::new(),
            claude_path: None,
            default_cwd: None,
            provider: "claude-cli".into(),
            model: usual(),
            effort: usual(),
            mode: "manual".into(),
            pace: "balanced".into(),
            remote_control: false,
            house_prompt: String::new(),
            paces: Paces::default(),
            total_cpu: DEFAULT_TOTAL_CPU,
            loadouts: vec![],
            recent_skills: vec![],
            accounts: vec![],
            own_account: String::new(),
            own_picture: None,
            account: OWN.into(),
            usage_look: None,
            usage_window: None,
            style: "clanker".into(),
            project_styles: BTreeMap::new(),
            style_grants: BTreeMap::new(),
            style_revision: 0,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConversationMeta {
    pub id: String,
    pub title: String,
    pub provider: String,
    pub model: String,
    #[serde(default = "usual")]
    pub effort: String,
    pub mode: String,
    pub pace: String,
    pub cwd: Option<String>,
    pub session_id: Option<String>,
    pub updated_at: i64,
    /// None when the setup screen was skipped.
    pub setup: Option<ChatSetup>,
    #[serde(default)]
    pub pinned: bool,
    /// The form of Clank it was given, and his colour; None leaves them to the interface.
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub tint: Option<u8>,
    /// The account it always works as; None follows the setting.
    #[serde(default)]
    pub account: Option<String>,
    /// The chat it works beside, if it is a lane.
    #[serde(default)]
    pub parent: Option<String>,
    /// When it was put away, in milliseconds since 1970. Lanes that went along with their main chat have the same time.
    #[serde(default)]
    pub archived_at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Conversation {
    #[serde(flatten)]
    pub meta: ConversationMeta,
    pub messages: Vec<Value>,
}

/// A folder the owner made in the list of chats. It has nothing to do with where a chat works.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Folder {
    pub id: String,
    pub name: String,
    /// Its colour; None leaves it to the interface.
    pub tint: Option<u8>,
}

/// How the owner arranged the list of chats.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Arrangement {
    pub folders: Vec<Folder>,
    /// Every chat that has a place, from top to bottom. Those that are not in it are newer, and come first.
    pub order: Vec<String>,
    /// The folder of each chat that is in one.
    pub places: BTreeMap<String, String>,
}

/// Where a chat came from that began in another app.
#[derive(Clone, Debug, PartialEq)]
pub struct Origin {
    /// What the other app calls it.
    pub key: String,
    pub chat: String,
    pub session_id: String,
    pub transcript: String,
    /// Its title over there.
    pub title: String,
    /// Until it goes on here or is deleted, it follows what happens to it over there.
    pub following: bool,
    /// The state of the transcript when its messages were read.
    pub read: Option<String>,
    /// Whether it is pinned over there, and whether it was put away.
    pub pinned: bool,
    pub archived: bool,
}

/// Where phones may reach this PC.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RemoteChoice {
    pub enabled: bool,
    /// The network it may be used on without Tailscale, by its router. None if there is none, or
    /// if the router could not be told; then only this address will do.
    pub home: Option<String>,
    pub address: Option<String>,
}

/// A paired phone.
pub struct Device {
    pub id: String,
    pub name: String,
    pub token_hash: Vec<u8>,
    pub paired_at: i64,
    pub last_seen_at: Option<i64>,
}

const META: &str = "id, title, provider, model, mode, pace, cwd, session_id, updated_at, setup, effort, pinned, icon, tint, account, parent, archived_at";

fn read_meta(row: &Row) -> rusqlite::Result<ConversationMeta> {
    Ok(ConversationMeta {
        id: row.get(0)?,
        title: row.get(1)?,
        provider: row.get(2)?,
        model: row.get(3)?,
        mode: row.get(4)?,
        pace: row.get(5)?,
        cwd: row.get(6)?,
        session_id: row.get(7)?,
        updated_at: row.get(8)?,
        // One that cannot be read asks about everything, rather than leaving the chat without limits.
        setup: row.get::<_, Option<String>>(9)?.map(|json| serde_json::from_str(&json).unwrap_or_default()),
        effort: row.get(10)?,
        pinned: row.get(11)?,
        icon: row.get(12)?,
        tint: row.get(13)?,
        account: row.get(14)?,
        parent: row.get(15)?,
        archived_at: row.get(16)?,
    })
}

fn text(error: impl std::fmt::Display) -> String {
    format!("Could not access saved data: {error}")
}

pub struct Store(Mutex<Connection>);

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        Self::init(Connection::open(path).map_err(text)?)
    }

    fn init(db: Connection) -> Result<Self, String> {
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS conversations (
                 id TEXT PRIMARY KEY,
                 title TEXT NOT NULL,
                 provider TEXT NOT NULL,
                 model TEXT NOT NULL,
                 mode TEXT NOT NULL,
                 pace TEXT NOT NULL DEFAULT 'balanced',
                 cwd TEXT,
                 session_id TEXT,
                 updated_at INTEGER NOT NULL,
                 messages TEXT NOT NULL,
                 setup TEXT,
                 effort TEXT NOT NULL DEFAULT 'default',
                 pinned INTEGER NOT NULL DEFAULT 0,
                 icon TEXT,
                 tint INTEGER,
                 account TEXT,
                 parent TEXT,
                 archived_at INTEGER
             );
             CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS remote (id INTEGER PRIMARY KEY CHECK (id = 1), enabled INTEGER NOT NULL, address TEXT);
             CREATE TABLE IF NOT EXISTS devices (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 token_hash BLOB NOT NULL,
                 paired_at INTEGER NOT NULL,
                 last_seen_at INTEGER
             );
             CREATE TABLE IF NOT EXISTS closing (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS arrangement (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS schedules (chat TEXT PRIMARY KEY, json TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS fetched (file TEXT PRIMARY KEY, path TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS origins (
                 key TEXT PRIMARY KEY,
                 chat TEXT NOT NULL UNIQUE,
                 session_id TEXT NOT NULL,
                 transcript TEXT NOT NULL,
                 title TEXT NOT NULL,
                 following INTEGER NOT NULL,
                 read TEXT,
                 pinned INTEGER NOT NULL DEFAULT 0,
                 archived INTEGER NOT NULL DEFAULT 0
             );",
        )
        .map_err(text)?;
        if db.prepare("SELECT home FROM remote").is_err() {
            db.execute_batch("ALTER TABLE remote ADD COLUMN home TEXT").map_err(text)?;
        }
        for (table, column) in [("conversations", "pinned"), ("origins", "pinned"), ("origins", "archived")] {
            if db.prepare(&format!("SELECT {column} FROM {table}")).is_err() {
                db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {column} INTEGER NOT NULL DEFAULT 0"))
                    .map_err(text)?;
            }
        }
        // What databases from before a chat had it do not have yet.
        for (column, kind) in [
            ("pace", "TEXT NOT NULL DEFAULT 'balanced'"),
            ("setup", "TEXT"),
            ("effort", "TEXT NOT NULL DEFAULT 'default'"),
            ("icon", "TEXT"),
            ("tint", "INTEGER"),
            ("account", "TEXT"),
            ("parent", "TEXT"),
            ("archived_at", "INTEGER"),
        ] {
            if db.prepare(&format!("SELECT {column} FROM conversations")).is_err() {
                db.execute_batch(&format!("ALTER TABLE conversations ADD COLUMN {column} {kind}")).map_err(text)?;
            }
        }
        Ok(Self(Mutex::new(db)))
    }

    pub fn list(&self) -> Result<Vec<ConversationMeta>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db
            .prepare(&format!(
                "SELECT {META} FROM conversations ORDER BY updated_at DESC"
            ))
            .map_err(text)?;
        let rows = query.query_map([], read_meta).map_err(text)?;
        rows.collect::<Result<_, _>>().map_err(text)
    }

    pub fn get(&self, id: &str) -> Result<Conversation, String> {
        self.find(id)?.ok_or_else(|| "That chat no longer exists.".into())
    }

    pub fn find(&self, id: &str) -> Result<Option<Conversation>, String> {
        let row: Option<(_, String)> = self
            .0
            .lock()
            .unwrap()
            .query_row(
                &format!("SELECT {META}, messages FROM conversations WHERE id = ?1"),
                [id],
                |row| Ok((read_meta(row)?, row.get(17)?)),
            )
            .optional()
            .map_err(text)?;
        row.map(|(meta, messages)| {
            let messages = serde_json::from_str(&messages).map_err(text)?;
            Ok(Conversation { meta, messages })
        })
        .transpose()
    }

    /// The messages of every chat whose saved text contains this string somewhere.
    pub fn messages_with(&self, string: &str) -> Result<Vec<Vec<Value>>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db
            .prepare("SELECT messages FROM conversations WHERE instr(messages, ?1) > 0")
            .map_err(text)?;
        let quoted = Value::from(string).to_string();
        let rows = query.query_map([quoted], |row| row.get::<_, String>(0)).map_err(text)?;
        rows.map(|row| serde_json::from_str(&row.map_err(text)?).map_err(text)).collect()
    }

    pub fn save(&self, conversation: &Conversation) -> Result<(), String> {
        let m = &conversation.meta;
        self.run(
            &format!(
                "INSERT OR REPLACE INTO conversations ({META}, messages)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)"
            ),
            params![
                m.id,
                m.title,
                m.provider,
                m.model,
                m.mode,
                m.pace,
                m.cwd,
                m.session_id,
                m.updated_at,
                m.setup.as_ref().map(serde_json::to_string).transpose().map_err(text)?,
                m.effort,
                m.pinned,
                m.icon,
                m.tint,
                m.account,
                m.parent,
                m.archived_at,
                serde_json::to_string(&conversation.messages).map_err(text)?
            ],
        )
    }

    /// Saves everything but the messages, which can be long.
    pub fn save_meta(&self, m: &ConversationMeta) -> Result<(), String> {
        self.run(
            "UPDATE conversations SET title = ?2, provider = ?3, model = ?4, mode = ?5, pace = ?6, cwd = ?7,
                 session_id = ?8, updated_at = ?9, setup = ?10, effort = ?11, pinned = ?12, icon = ?13, tint = ?14, account = ?15,
                 parent = ?16, archived_at = ?17 WHERE id = ?1",
            params![
                m.id,
                m.title,
                m.provider,
                m.model,
                m.mode,
                m.pace,
                m.cwd,
                m.session_id,
                m.updated_at,
                m.setup.as_ref().map(serde_json::to_string).transpose().map_err(text)?,
                m.effort,
                m.pinned,
                m.icon,
                m.tint,
                m.account,
                m.parent,
                m.archived_at,
            ],
        )
    }

    pub fn save_messages(&self, id: &str, messages: &[Value]) -> Result<(), String> {
        let messages = serde_json::to_string(messages).map_err(text)?;
        self.run("UPDATE conversations SET messages = ?2 WHERE id = ?1", params![id, messages])
    }

    pub fn origins(&self) -> Result<Vec<Origin>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db
            .prepare("SELECT key, chat, session_id, transcript, title, following, read, pinned, archived FROM origins")
            .map_err(text)?;
        let rows = query.query_map([], |row| {
            Ok(Origin {
                key: row.get(0)?,
                chat: row.get(1)?,
                session_id: row.get(2)?,
                transcript: row.get(3)?,
                title: row.get(4)?,
                following: row.get(5)?,
                read: row.get(6)?,
                pinned: row.get(7)?,
                archived: row.get(8)?,
            })
        });
        rows.map_err(text)?.collect::<Result<_, _>>().map_err(text)
    }

    pub fn origin(&self, chat: &str) -> Result<Option<Origin>, String> {
        Ok(self.origins()?.into_iter().find(|origin| origin.chat == chat))
    }

    pub fn save_origin(&self, origin: &Origin) -> Result<(), String> {
        let Origin { key, chat, session_id, transcript, title, following, read, pinned, archived } = origin;
        self.run(
            "INSERT OR REPLACE INTO origins (key, chat, session_id, transcript, title, following, read, pinned, archived)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![key, chat, session_id, transcript, title, following, read, pinned, archived],
        )
    }

    /// From here on the chat is ClankerGUI's own. What stays keeps it from being brought in again.
    pub fn stop_following(&self, chat: &str) -> Result<(), String> {
        self.run("UPDATE origins SET following = 0 WHERE chat = ?1", [chat])
    }

    fn run(&self, sql: &str, values: impl rusqlite::Params) -> Result<(), String> {
        self.0.lock().unwrap().execute(sql, values).map_err(text)?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        self.run("DELETE FROM conversations WHERE id = ?1", [id])
    }

    pub fn settings(&self) -> Result<Settings, String> {
        let json: Option<String> = self
            .0
            .lock()
            .unwrap()
            .query_row("SELECT json FROM settings WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(text)?;
        json.map_or(Ok(Settings::default()), |j| {
            serde_json::from_str(&j).map_err(text)
        })
    }

    pub fn save_settings(&self, settings: &Settings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(text)?;
        self.run("INSERT OR REPLACE INTO settings (id, json) VALUES (1, ?1)", [json])
    }

    pub fn arrangement(&self) -> Result<Arrangement, String> {
        let db = self.0.lock().unwrap();
        let json: Option<String> = db.query_row("SELECT json FROM arrangement", [], |row| row.get(0)).optional().map_err(text)?;
        json.map_or(Ok(Arrangement::default()), |json| serde_json::from_str(&json).map_err(text))
    }

    pub fn save_arrangement(&self, arrangement: &Arrangement) -> Result<(), String> {
        let json = serde_json::to_string(arrangement).map_err(text)?;
        self.run("INSERT OR REPLACE INTO arrangement (id, json) VALUES (1, ?1)", [json])
    }

    /// What the app noted for its next start.
    pub fn closing<T: DeserializeOwned + Default>(&self) -> T {
        let db = self.0.lock().unwrap();
        let json: Option<String> = db.query_row("SELECT json FROM closing", [], |row| row.get(0)).ok();
        json.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default()
    }

    pub fn save_closing(&self, note: &impl Serialize) -> Result<(), String> {
        let json = serde_json::to_string(note).map_err(text)?;
        self.run("INSERT OR REPLACE INTO closing (id, json) VALUES (1, ?1)", [json])
    }

    /// What each chat has scheduled, for chats that have anything.
    /// Where files from the cloud were saved, by their ids. Those that are gone by now are left out.
    pub fn fetched(&self, files: &[String]) -> Result<HashMap<String, PathBuf>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare("SELECT path FROM fetched WHERE file = ?1").map_err(text)?;
        let mut places = HashMap::new();
        for file in files {
            let path: Option<String> = query.query_row([file], |row| row.get(0)).optional().map_err(text)?;
            places.extend(path.map(PathBuf::from).filter(|path| path.is_file()).map(|path| (file.clone(), path)));
        }
        Ok(places)
    }

    pub fn save_fetched(&self, file: &str, path: &Path) -> Result<(), String> {
        self.run("INSERT OR REPLACE INTO fetched (file, path) VALUES (?1, ?2)", params![file, path.to_string_lossy()])
    }

    pub fn is_fetched(&self, path: &str) -> Result<bool, String> {
        let db = self.0.lock().unwrap();
        db.query_row("SELECT EXISTS (SELECT 1 FROM fetched WHERE path = ?1)", [path], |row| row.get(0)).map_err(text)
    }

    pub fn schedules(&self) -> Result<HashMap<String, Vec<Schedule>>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db.prepare("SELECT chat, json FROM schedules").map_err(text)?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))).map_err(text)?;
        rows.map(|row| row.map_err(text).map(|(chat, json)| (chat, serde_json::from_str(&json).unwrap_or_default()))).collect()
    }

    pub fn save_schedules(&self, chat: &str, schedules: &[Schedule]) -> Result<(), String> {
        if schedules.is_empty() {
            return self.run("DELETE FROM schedules WHERE chat = ?1", [chat]);
        }
        let json = serde_json::to_string(schedules).map_err(text)?;
        self.run("INSERT OR REPLACE INTO schedules (chat, json) VALUES (?1, ?2)", [chat, &json])
    }

    pub fn remote(&self) -> Result<RemoteChoice, String> {
        let db = self.0.lock().unwrap();
        let row = db.query_row("SELECT enabled, address, home FROM remote", [], |row| {
            Ok(RemoteChoice { enabled: row.get(0)?, address: row.get(1)?, home: row.get(2)? })
        });
        Ok(row.optional().map_err(text)?.unwrap_or_default())
    }

    pub fn save_remote(&self, RemoteChoice { enabled, address, home }: &RemoteChoice) -> Result<(), String> {
        self.run("INSERT OR REPLACE INTO remote (id, enabled, address, home) VALUES (1, ?1, ?2, ?3)", params![enabled, address, home])
    }

    pub fn devices(&self) -> Result<Vec<Device>, String> {
        let db = self.0.lock().unwrap();
        let mut query = db
            .prepare("SELECT id, name, token_hash, paired_at, last_seen_at FROM devices ORDER BY paired_at DESC")
            .map_err(text)?;
        let rows = query.query_map([], |row| {
            Ok(Device {
                id: row.get(0)?,
                name: row.get(1)?,
                token_hash: row.get(2)?,
                paired_at: row.get(3)?,
                last_seen_at: row.get(4)?,
            })
        });
        rows.map_err(text)?.collect::<Result<_, _>>().map_err(text)
    }

    pub fn add_device(&self, device: &Device) -> Result<(), String> {
        let Device { id, name, token_hash, paired_at, last_seen_at } = device;
        self.run("INSERT INTO devices VALUES (?1, ?2, ?3, ?4, ?5)", params![id, name, token_hash, paired_at, last_seen_at])
    }

    pub fn device_seen(&self, id: &str, at: i64) -> Result<(), String> {
        self.run("UPDATE devices SET last_seen_at = ?2 WHERE id = ?1", params![id, at])
    }

    pub fn remove_device(&self, id: &str) -> Result<(), String> {
        self.run("DELETE FROM devices WHERE id = ?1", [id])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn conversations_and_settings_round_trip() {
        let store = Store::init(Connection::open_in_memory().unwrap()).unwrap();
        assert_eq!(store.settings().unwrap(), Settings::default());
        let settings = Settings {
            theme: "light".into(),
            ..Default::default()
        };
        store.save_settings(&settings).unwrap();
        assert_eq!(store.settings().unwrap(), settings);

        let mut chat = Conversation {
            meta: ConversationMeta {
                id: "a".into(),
                title: "First".into(),
                provider: "claude-cli".into(),
                model: "default".into(),
                effort: "high".into(),
                mode: "manual".into(),
                pace: "quiet".into(),
                cwd: Some("C:\\work".into()),
                session_id: None,
                updated_at: 1,
                setup: None,
                pinned: true,
                icon: Some("rocket".into()),
                tint: Some(3),
                account: Some("work".into()),
                parent: Some("main".into()),
                archived_at: Some(7),
            },
            messages: vec![json!({ "role": "user", "text": "héllo 🤖" })],
        };
        store.save(&chat).unwrap();
        chat.meta.session_id = Some("s1".into());
        chat.meta.title = "Renamed".into();
        chat.meta.setup = Some(ChatSetup { note: "n".into(), ..Default::default() });
        store.save(&chat).unwrap();
        assert_eq!(store.get("a").unwrap(), chat);
        (chat.meta.icon, chat.meta.tint) = (None, Some(12));
        store.save_meta(&chat.meta).unwrap();
        assert_eq!(store.list().unwrap(), vec![chat.meta]);
        store.delete("a").unwrap();
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn older_databases_gain_what_chats_have_now() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, provider TEXT NOT NULL,
                 model TEXT NOT NULL, mode TEXT NOT NULL, cwd TEXT, session_id TEXT,
                 updated_at INTEGER NOT NULL, messages TEXT NOT NULL);
             INSERT INTO conversations VALUES ('a', 'Old', 'claude-cli', 'default', 'manual', NULL, NULL, 1, '[]');",
        )
        .unwrap();
        let mut chat = Store::init(db).unwrap().get("a").unwrap();
        assert_eq!((chat.meta.pace.as_str(), chat.meta.effort.as_str(), chat.meta.updated_at), ("balanced", "default", 1));
        assert_eq!((&chat.meta.icon, chat.meta.tint), (&None, None));
        chat.meta.pace = "quiet".into();
        let store = Store::open(Path::new(":memory:")).unwrap();
        store.save(&chat).unwrap();
        assert_eq!(store.get("a").unwrap(), chat);
    }
}
