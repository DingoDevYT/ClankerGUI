//! Chats the owner already has with Claude Code: those in the Claude app, and those from a terminal.
//! Chats in the cloud keep the same kind of transcript, so what reads one is used for them too.

use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    env, fs,
    fs::File,
    io::{self, BufRead, BufReader, Cursor, Read, Seek, SeekFrom},
    mem,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{
    Deserialize,
    de::{DeserializeOwned, IgnoredAny},
};
use serde_json::{Value, json};

use super::{
    ProviderEvent,
    claude_cli::{Translator, mode_id, pictures},
};
use crate::{
    conversation::{apply_event, title},
    images,
    setup::usual,
};

/// The latest messages of the owner to show, and how much there may be in all, in bytes.
const MAX_TURNS: usize = 150;
const MAX_SIZE: usize = 4_000_000;
const MAX_OUTPUT: usize = 4_000;
/// What Claude Code notes for itself. Most of a transcript, and never needed here.
const SKIPPED: [&[u8]; 3] = [br#"{"type":"api-request"#, br#"{"type":"file-history"#, br#"{"type":"data-flow"#];
const SHORTENED: &str = "*This is the latest part of a long chat. Claude still knows the rest.*";
const EMPTY: &str = "*There is nothing to show from this chat, but Claude can carry on with it.*";

#[derive(Clone, Debug, PartialEq)]
pub struct Past {
    /// Its id in the Claude app, or the session's when it came from a terminal.
    pub key: String,
    pub session_id: String,
    pub transcript: PathBuf,
    pub title: String,
    pub cwd: Option<String>,
    pub updated_at: i64,
    pub model: String,
    pub effort: String,
    pub mode: String,
    /// Put away in the Claude app.
    pub archived: bool,
    pub pinned: bool,
}

/// How the Claude app describes one of its chats.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    session_id: String,
    cli_session_id: Option<String>,
    cwd: Option<String>,
    title: Option<String>,
    last_activity_at: Option<f64>,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
    is_archived: Option<bool>,
    /// What the Claude app calls pinned.
    is_starred: Option<bool>,
}

/// A line of what was typed in a terminal.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Typed {
    display: String,
    timestamp: f64,
    project: Option<String>,
    session_id: Option<String>,
}

/// Remembers every file it has read, so looking again only costs what has changed.
pub struct Finder {
    app: PathBuf,
    configs: Vec<PathBuf>,
    seen: HashMap<PathBuf, (Option<SystemTime>, Vec<Past>)>,
}

impl Finder {
    pub fn new() -> Self {
        let folder = |name: &str| env::var_os(name).map(PathBuf::from).unwrap_or_default();
        let mut configs = vec![folder("CLAUDE_CONFIG_DIR"), folder("USERPROFILE").join(".claude")];
        configs.retain(|config| config.join("projects").is_dir());
        configs.dedup();
        Self { app: folder("APPDATA").join("Claude").join("claude-code-sessions"), configs, seen: HashMap::new() }
    }

    pub fn find(&mut self) -> Vec<Past> {
        let in_folder = |folder: PathBuf| fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path());
        // One folder for each account, and in it one for each organization.
        let entries = in_folder(self.app.clone()).flat_map(in_folder).flat_map(in_folder).filter(|path| {
            let name = path.file_name().unwrap_or_default().to_string_lossy();
            name.starts_with("local_") && name.ends_with(".json")
        });
        let mut found: Vec<Past> = entries.collect::<Vec<_>>().iter().flat_map(|path| self.read(path, app_chat)).collect();
        let mut known: HashSet<String> = found.iter().map(|past| past.session_id.clone()).collect();
        for typed in self.configs.iter().map(|config| config.join("history.jsonl")).collect::<Vec<_>>() {
            let chats = self.read(&typed, terminal_chats).into_iter();
            found.extend(chats.filter(|past| known.insert(past.session_id.clone())));
        }
        found
    }

    fn read(&mut self, path: &Path, read: fn(&str, &[PathBuf]) -> Option<Vec<Past>>) -> Vec<Past> {
        let changed = fs::metadata(path).and_then(|m| m.modified()).ok();
        if let Some((_, chats)) = self.seen.get(path).filter(|(time, _)| *time == changed) {
            return chats.clone();
        }
        // One that is being written right now is read the next time.
        let Some(chats) = fs::read_to_string(path).ok().and_then(|text| read(&text, &self.configs)) else {
            return self.seen.get(path).map(|(_, chats)| chats.clone()).unwrap_or_default();
        };
        self.seen.insert(path.into(), (changed, chats.clone()));
        chats
    }
}

fn app_chat(text: &str, configs: &[PathBuf]) -> Option<Vec<Past>> {
    let entry: Entry = serde_json::from_str(text).ok()?;
    let chat = || {
        let session_id = entry.cli_session_id?;
        let transcript = transcript(configs, entry.cwd.as_deref().unwrap_or_default(), &session_id)?;
        Some(Past {
            key: entry.session_id,
            session_id,
            transcript,
            title: entry.title.filter(|t| !t.trim().is_empty()).unwrap_or_else(|| "Untitled chat".into()),
            cwd: entry.cwd,
            updated_at: entry.last_activity_at.unwrap_or_default() as i64,
            model: entry.model.unwrap_or_else(usual),
            effort: entry.effort.unwrap_or_else(usual),
            mode: mode_id(entry.permission_mode.as_deref().unwrap_or("default")),
            archived: entry.is_archived.unwrap_or_default(),
            pinned: entry.is_starred.unwrap_or_default(),
        })
    };
    Some(chat().into_iter().collect())
}

fn terminal_chats(text: &str, configs: &[PathBuf]) -> Option<Vec<Past>> {
    let mut chats: HashMap<String, Past> = HashMap::new();
    for typed in text.lines().filter_map(|line| serde_json::from_str::<Typed>(line).ok()) {
        let Some(id) = typed.session_id else { continue };
        let past = chats.entry(id.clone()).or_insert_with(|| Past {
            key: id.clone(),
            session_id: id,
            transcript: PathBuf::new(),
            title: String::new(),
            cwd: typed.project,
            updated_at: 0,
            model: usual(),
            effort: usual(),
            mode: mode_id("default"),
            archived: false,
            pinned: false,
        });
        past.updated_at = past.updated_at.max(typed.timestamp as i64);
        // A command such as /model says nothing about the chat.
        if past.title.is_empty() && !typed.display.starts_with('/') {
            past.title = title(&typed.display, &[]);
        }
    }
    let located = chats.into_values().filter(|past| !past.title.is_empty()).filter_map(|past| {
        let transcript = transcript(configs, past.cwd.as_deref().unwrap_or_default(), &past.session_id)?;
        Some(Past { transcript, ..past })
    });
    Some(located.collect())
}

/// Claude Code keeps a chat in a folder named after the one it worked in.
fn transcript(configs: &[PathBuf], cwd: &str, session_id: &str) -> Option<PathBuf> {
    let folder: String = cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let file = format!("{session_id}.jsonl");
    let usual = configs.iter().map(|config| config.join("projects").join(&folder).join(&file)).find(|path| path.is_file());
    // Long names are cut short, and a chat can move to another folder.
    usual.or_else(|| {
        let folders = configs.iter().filter_map(|config| fs::read_dir(config.join("projects")).ok()).flatten().flatten();
        folders.map(|folder| folder.path().join(&file)).find(|path| path.is_file())
    })
}

/// Where Claude Code keeps its chats on this PC.
pub fn transcript_folders() -> Vec<PathBuf> {
    Finder::new().configs.iter().map(|config| config.join("projects")).collect()
}

/// The transcript of a session on this PC.
pub fn transcript_of(cwd: &str, session_id: &str) -> Option<PathBuf> {
    transcript(&Finder::new().configs, cwd, session_id)
}

/// When Claude last wrote to a chat, in milliseconds since 1970.
pub fn last_written(cwd: &str, session_id: &str) -> Option<i64> {
    let file = fs::metadata(transcript_of(cwd, session_id)?).ok()?;
    Some(file.modified().ok()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64)
}

/// Changes whenever the transcript does. None once it is gone.
pub fn stamp(transcript: &Path) -> Option<String> {
    let file = fs::metadata(transcript).ok()?;
    let time = file.modified().ok()?.duration_since(UNIX_EPOCH).unwrap_or_default();
    Some(format!("{} {}", file.len(), time.as_millis()))
}

/// The little that is needed of every line to know which ones belong to the chat.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Head<'a> {
    #[serde(borrow, rename = "type")]
    kind: Cow<'a, str>,
    #[serde(borrow)]
    uuid: Option<Cow<'a, str>>,
    #[serde(borrow)]
    parent_uuid: Option<Cow<'a, str>>,
    /// Where the chat went on after it was summarized.
    #[serde(borrow)]
    logical_parent_uuid: Option<Cow<'a, str>>,
    is_sidechain: Option<bool>,
    is_meta: Option<bool>,
    is_compact_summary: Option<bool>,
    #[serde(borrow)]
    origin: Option<Origin<'a>>,
    tool_use_result: Option<IgnoredAny>,
    #[serde(borrow)]
    attachment: Option<Attachment<'a>>,
}

#[derive(Deserialize)]
struct Attachment<'a> {
    #[serde(borrow, rename = "type")]
    kind: Cow<'a, str>,
}

#[derive(Deserialize)]
struct Origin<'a> {
    #[serde(borrow)]
    kind: Option<Cow<'a, str>>,
}

struct Line {
    start: u64,
    length: usize,
    uuid: u128,
    parent: Option<u128>,
    /// Something the owner sent, which later parts answer.
    prompt: bool,
    shown: bool,
}

/// Transcripts name their lines with UUIDs; as numbers a million of them stay small.
fn number(uuid: &str) -> u128 {
    uuid.chars().filter_map(|c| c.to_digit(16)).fold(0, |all, digit| all << 4 | u128::from(digit))
}

fn lines(file: impl Read) -> io::Result<Vec<Line>> {
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let (mut lines, mut bytes, mut start) = (vec![], vec![], 0);
    loop {
        bytes.clear();
        let length = reader.read_until(b'\n', &mut bytes)?;
        if length == 0 {
            return Ok(lines);
        }
        let at = start;
        start += length as u64;
        if SKIPPED.iter().any(|skipped| bytes.starts_with(skipped)) {
            continue;
        }
        let Ok(head) = serde_json::from_slice::<Head>(&bytes) else { continue };
        let Some(uuid) = head.uuid.filter(|_| head.is_sidechain != Some(true)) else { continue };
        let parent = head.parent_uuid.or(head.logical_parent_uuid);
        let own = head.origin.and_then(|origin| origin.kind).is_none_or(|kind| kind == "human");
        let hidden = head.is_meta == Some(true) || head.is_compact_summary == Some(true);
        lines.push(Line {
            start: at,
            length,
            uuid: number(&uuid),
            parent: parent.map(|parent| number(&parent)),
            prompt: head.kind == "user" && own && !hidden && head.tool_use_result.is_none(),
            shown: !hidden
                && match &*head.kind {
                    "user" | "assistant" => true,
                    // Sent while Claude was still working.
                    "attachment" => head.attachment.is_some_and(|attachment| attachment.kind == "queued_command"),
                    _ => false,
                },
        });
    }
}

/// Which lines to show: going back over a message starts another branch, and only the one
/// that was written last counts.
fn latest_branch(lines: &[Line]) -> Vec<&Line> {
    let places: HashMap<u128, usize> = lines.iter().enumerate().map(|(i, line)| (line.uuid, i)).collect();
    let mut branch = HashSet::new();
    let mut at = lines.len().checked_sub(1);
    // Before a gap there is no telling what was taken back, so all of it is shown.
    let mut unknown = 0;
    while let Some(place) = at.filter(|place| branch.insert(*place)) {
        at = lines[place].parent.and_then(|parent| places.get(&parent).copied());
        if at.is_none() && lines[place].parent.is_some() {
            unknown = place;
        }
    }
    let mut on = true;
    let kept = lines.iter().enumerate().filter(|(place, line)| {
        if line.prompt {
            on = *place < unknown || branch.contains(place);
        }
        on && line.shown
    });
    kept.map(|(_, line)| line).collect()
}

/// A place in a transcript to go back to, by the ids of its entries.
#[derive(Debug, PartialEq)]
pub struct Point {
    pub prompt: String,
    /// None when it is the first thing that was said.
    pub before: Option<String>,
}

/// Finds something the owner said by its words. `later` is how often the same was said after it.
pub fn find_prompt(transcript: &Path, said: &str, later: usize) -> Option<Point> {
    let mut file = File::open(transcript).ok()?;
    let lines = lines(&mut file).ok()?;
    let wanted = clean(said);
    // What the app told Claude along with the message stands before it.
    let after_more = format!("\n\n{wanted}");
    let shown = latest_branch(&lines);
    let found = shown.iter().enumerate().rev().filter_map(|(place, line)| {
        let mut bytes = vec![0; line.length];
        file.seek(SeekFrom::Start(line.start)).and_then(|_| file.read_exact(&mut bytes)).ok()?;
        let entry: Value = parse(&bytes).ok()?;
        let content = words(&entry)?.0;
        let blocks = content.as_array().into_iter().flatten().map(|block| &block["text"]).chain([content]);
        let mut texts = blocks.filter_map(Value::as_str).map(clean);
        let id = |key: &str| entry[key].as_str().map(String::from);
        let before = if place == 0 { None } else { id("parentUuid") };
        texts.any(|text| text == wanted || text.ends_with(&after_more)).then(|| Some(Point { prompt: id("uuid")?, before }))?
    });
    found.fuse().nth(later)
}

/// The messages of a chat, as ClankerGUI keeps them. Pictures the owner sent go into `folder`.
pub fn messages(transcript: &Path, folder: &Path) -> Result<Vec<Value>, String> {
    File::open(transcript).and_then(|file| read(file, folder)).map_err(|e| format!("Could not read this chat from Claude Code: {e}"))
}

/// The same for a transcript that is no file.
pub fn messages_of(entries: &[Value], folder: &Path) -> Vec<Value> {
    let text: String = entries.iter().map(|entry| format!("{entry}\n")).collect();
    read(Cursor::new(text), folder).unwrap_or_default()
}

fn read(mut file: impl Read + Seek, folder: &Path) -> io::Result<Vec<Value>> {
    let lines = lines(&mut file)?;
    let shown = latest_branch(&lines);
    let prompts: Vec<usize> = shown.iter().enumerate().filter(|(_, line)| line.prompt).map(|(i, _)| i).collect();
    let first = prompts.len().checked_sub(MAX_TURNS).map_or(0, |skipped| prompts[skipped]);
    let mut reading = Reading { folder: folder.into(), ..Default::default() };
    let mut bytes = vec![];
    for line in &shown[first..] {
        bytes.resize(line.length, 0);
        file.seek(SeekFrom::Start(line.start))?;
        file.read_exact(&mut bytes)?;
        if let Ok(line) = parse(&bytes) {
            reading.add(&line);
        }
    }
    Ok(shorten(reading.finish(), first > 0))
}

fn parse<T: DeserializeOwned>(bytes: &[u8]) -> serde_json::Result<T> {
    serde_json::from_slice(bytes)
}

/// Keeps the end of a chat that is too much to show, and says so.
fn shorten(mut messages: Vec<Value>, mut shortened: bool) -> Vec<Value> {
    let mut size = 0;
    let fits = messages.iter().rev().take_while(|message| {
        size += message.to_string().len();
        size <= MAX_SIZE
    });
    let extra = messages.len() - fits.count().max(1).min(messages.len());
    if extra > 0 {
        messages.drain(..extra);
        shortened = true;
    }
    if shortened || messages.is_empty() {
        let text = if messages.is_empty() { EMPTY } else { SHORTENED };
        messages.insert(0, reply("start", json!([{ "type": "text", "text": text }])));
    }
    messages
}

fn reply(id: &str, parts: Value) -> Value {
    let summary = json!({ "stopped": false, "durationMs": null, "outputTokens": null });
    json!({ "id": id, "role": "assistant", "parts": parts, "summary": summary })
}

/// Turns the entries of a transcript into what they add to a reply.
#[derive(Default)]
pub struct Steps {
    translator: Translator,
    /// Helpers still at work.
    helpers: HashSet<String>,
}

impl Steps {
    /// Nothing for what somebody said.
    pub fn read(&mut self, entry: &Value) -> Vec<ProviderEvent> {
        let at = time_of(entry).unwrap_or_default();
        match entry["type"].as_str().unwrap_or_default() {
            _ if entry["isSidechain"] == true => vec![],
            "assistant" => self.answer(entry, at),
            "user" if !entry["toolUseResult"].is_null() => self.results(entry, at),
            _ => words(entry).map(|(content, _)| spoken(content)).and_then(|text| self.reported(&text, at)).into_iter().collect(),
        }
    }

    fn answer(&mut self, entry: &Value, at: i64) -> Vec<ProviderEvent> {
        let mut events = self.translator.assistant(entry);
        let sent = |event: &ProviderEvent| match event {
            ProviderEvent::ToolCall { id, name, input, .. } if ["Agent", "Task"].contains(&name.as_str()) => {
                let input = input.clone().unwrap_or_default();
                Some(ProviderEvent::HelperStarted {
                    id: id.clone(),
                    name: input["description"].as_str().unwrap_or("Helper").into(),
                    kind: input["subagent_type"].as_str().map(String::from),
                    at,
                })
            }
            _ => None,
        };
        let started: Vec<ProviderEvent> = events.iter().filter_map(sent).collect();
        self.helpers.extend(started.iter().filter_map(|event| match event {
            ProviderEvent::HelperStarted { id, .. } => Some(id.clone()),
            _ => None,
        }));
        events.extend(started);
        events
    }

    fn results(&mut self, entry: &Value, at: i64) -> Vec<ProviderEvent> {
        let result = json!({ "message": entry["message"], "tool_use_result": entry["toolUseResult"] });
        let mut events = vec![];
        for mut event in self.translator.tool_results(&result) {
            let ProviderEvent::ToolResult { id, output, is_error, media, .. } = &mut event else {
                // The answers to a question, which go with it.
                events.push(event);
                continue;
            };
            *output = shorter(output);
            // There can be thousands of screenshots, and the transcript already holds them.
            media.clear();
            if !self.helpers.contains(id) {
                events.push(event);
            } else if entry["toolUseResult"]["isAsync"] != true {
                // One in the background has only been sent off, and reports back later.
                events.extend(self.finished(id, if *is_error { "failed" } else { "completed" }, output.clone(), at));
            }
        }
        events
    }

    /// A helper in the background is done.
    fn reported(&mut self, text: &str, at: i64) -> Option<ProviderEvent> {
        let text = text.strip_prefix("<task-notification>")?;
        let tag = |name: &str| {
            let (_, rest) = text.split_once(&format!("<{name}>"))?;
            Some(rest.split_once(&format!("</{name}>"))?.0.trim())
        };
        let report = tag("result").or(tag("summary")).unwrap_or_default();
        self.finished(tag("tool-use-id")?, tag("status").unwrap_or("completed"), shorter(report), at)
    }

    fn finished(&mut self, id: &str, outcome: &str, report: String, at: i64) -> Option<ProviderEvent> {
        let known = self.helpers.remove(id);
        known.then(|| ProviderEvent::HelperFinished { id: id.into(), outcome: outcome.into(), report, at })
    }
}

fn time_of(entry: &Value) -> Option<i64> {
    entry["timestamp"].as_str().and_then(milliseconds)
}

/// What an entry has somebody say, and who.
fn words(entry: &Value) -> Option<(&Value, &Value)> {
    let attachment = &entry["attachment"];
    match entry["type"].as_str()? {
        "user" if entry["toolUseResult"].is_null() => Some((&entry["message"]["content"], &entry["origin"])),
        "attachment" if attachment["isMeta"] != true => Some((&attachment["prompt"], &attachment["origin"])),
        _ => None,
    }
}

fn spoken(content: &Value) -> String {
    match content {
        Value::Array(blocks) => {
            let texts = blocks.iter().filter_map(|block| block["text"].as_str());
            texts.map(clean).filter(|text| !text.is_empty()).collect::<Vec<_>>().join("\n\n")
        }
        content => clean(content.as_str().unwrap_or_default()),
    }
}

#[derive(Default)]
struct Reading {
    messages: Vec<Value>,
    steps: Steps,
    /// The message each helper still at work was sent from.
    places: HashMap<String, usize>,
    last: i64,
    folder: PathBuf,
}

impl Reading {
    fn add(&mut self, line: &Value) {
        self.last = time_of(line).unwrap_or(self.last);
        let id = line["uuid"].as_str().unwrap_or_default();
        if let Some((content, origin)) = words(line) {
            self.said(id, content, origin);
        }
        let events = self.steps.read(line);
        self.apply(id, events);
    }

    fn said(&mut self, id: &str, content: &Value, origin: &Value) {
        let text = spoken(content);
        let theirs = origin["kind"].as_str().is_none_or(|kind| kind == "human");
        if !theirs || ["<task-notification>", "<local-command"].iter().any(|start| text.starts_with(start)) {
            return;
        }
        let pictures: Vec<PathBuf> =
            pictures(content).iter().filter_map(|address| images::save_address(&self.folder, address)).collect();
        if !text.is_empty() || !pictures.is_empty() {
            let parts = json!([{ "type": "text", "text": text }]);
            self.messages.push(json!({ "id": id, "role": "user", "parts": parts, "attachments": pictures }));
            self.steps.translator = Translator::default();
        }
    }

    fn apply(&mut self, id: &str, events: Vec<ProviderEvent>) {
        let ends = |event: &ProviderEvent| matches!(event, ProviderEvent::ToolResult { .. } | ProviderEvent::HelperFinished { .. });
        if !events.iter().all(ends) && self.messages.last().is_none_or(|message| message["role"] == "user") {
            let mut reply = reply(id, json!([]));
            reply["startedAt"] = json!(self.last);
            self.messages.push(reply);
        }
        for event in events {
            let sent_from = match &event {
                ProviderEvent::HelperFinished { id, .. } => self.places.remove(id),
                _ => None,
            };
            let Some(place) = sent_from.or(self.messages.len().checked_sub(1)) else { return };
            apply_event(&mut self.messages[place], &event);
            if let ProviderEvent::HelperStarted { id, .. } = event {
                self.places.insert(id, place);
            }
        }
    }

    fn finish(mut self) -> Vec<Value> {
        for id in mem::take(&mut self.steps.helpers) {
            let stopped = ProviderEvent::HelperFinished { id, outcome: "stopped".into(), report: String::new(), at: self.last };
            self.apply("", vec![stopped]);
        }
        self.messages
    }
}

fn shorter(text: &str) -> String {
    match text.char_indices().nth(MAX_OUTPUT) {
        Some((end, _)) => format!("{}\n… output shortened", &text[..end]),
        None => text.into(),
    }
}

/// What the owner typed, without what the app put around it.
pub fn clean(text: &str) -> String {
    let mut text = text.to_string();
    while let Some(start) = text.find("<system-reminder>") {
        let end = text[start..].find("</system-reminder>").map_or(text.len(), |end| start + end + "</system-reminder>".len());
        text.replace_range(start..end, "");
    }
    // A slash command is kept as its name and what followed it.
    let tag = |name: &str| text.split_once(&format!("<{name}>"))?.1.split_once(&format!("</{name}>")).map(|(inside, _)| inside.trim());
    if let Some(command) = tag("command-name") {
        return format!("{command} {}", tag("command-args").unwrap_or_default()).trim().into();
    }
    text.trim().into()
}

/// Milliseconds since 1970 for a time such as 2026-12-30T01:02:03.456Z.
pub fn milliseconds(time: &str) -> Option<i64> {
    let part = |from: usize, to: usize| time.get(from..to)?.parse::<i64>().ok();
    let (year, month, day) = (part(0, 4)?, part(5, 7)?, part(8, 10)?);
    // Counting from March puts the leap day last.
    let (year, month) = if month > 2 { (year, month - 3) } else { (year - 1, month + 9) };
    let days = 365 * year + year / 4 - year / 100 + year / 400 + (153 * month + 2) / 5 + day - 1 - 719_468;
    let seconds = ((days * 24 + part(11, 13)?) * 60 + part(14, 16)?) * 60 + part(17, 19)?;
    Some(seconds * 1000 + part(20, 23).unwrap_or_default())
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::util::random;

    fn folder() -> PathBuf {
        let folder = env::temp_dir().join(format!("clankergui-past-{}", random::<8>()));
        fs::create_dir_all(&folder).unwrap();
        folder
    }

    /// One line of a transcript, with ids made from small numbers.
    fn line(id: u32, parent: u32, kind: &str, rest: Value) -> String {
        let uuid = |id: u32| format!("00000000-0000-4000-8000-{id:012}");
        let mut line = json!({
            "parentUuid": (parent > 0).then(|| uuid(parent)), "isSidechain": false, "type": kind, "uuid": uuid(id),
            "timestamp": format!("2026-12-30T00:00:{:02}.000Z", id % 60),
        });
        line.as_object_mut().unwrap().extend(rest.as_object().unwrap().clone());
        line.to_string()
    }

    fn said(id: u32, parent: u32, text: &str) -> String {
        line(id, parent, "user", json!({ "message": { "content": text }, "origin": { "kind": "human" } }))
    }

    fn wrote(id: u32, parent: u32, block: Value) -> String {
        line(id, parent, "assistant", json!({ "message": { "id": format!("m{id}"), "content": [block] } }))
    }

    fn result(id: u32, parent: u32, tool: &str, output: &str, details: Value) -> String {
        let block = json!({ "type": "tool_result", "tool_use_id": tool, "content": output });
        line(id, parent, "user", json!({ "message": { "content": [block] }, "toolUseResult": details }))
    }

    pub fn write(lines: &[String]) -> PathBuf {
        let path = folder().join("chat.jsonl");
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        path
    }

    pub fn short_chat(text: &str) -> PathBuf {
        write(&[said(1, 0, text), wrote(2, 1, json!({ "type": "text", "text": "Sure." }))])
    }

    fn read(transcript: &Path) -> Result<Vec<Value>, String> {
        messages(transcript, transcript.parent().unwrap())
    }

    fn texts(messages: &[Value]) -> Vec<String> {
        let text = |m: &Value| format!("{}: {}", m["role"].as_str().unwrap(), crate::conversation::message_text(m));
        messages.iter().map(text).collect()
    }

    #[test]
    fn a_transcript_becomes_messages() {
        let text = |text: &str| json!({ "type": "text", "text": text });
        let chat = read(&write(&[
            r#"{"type":"api-request-blob","message":{"uuid":"x"}}"#.into(),
            said(1, 0, "<system-reminder>Not theirs</system-reminder>\nFix it"),
            wrote(2, 1, text("Looking")),
            wrote(3, 2, json!({ "type": "tool_use", "id": "t", "name": "Bash", "input": { "command": "ls" } })),
            result(4, 3, "t", &"x".repeat(9_000), json!("done")),
            line(5, 4, "attachment", json!({ "attachment": { "type": "queued_command", "prompt": "Also this", "origin": { "kind": "human" } } })),
            wrote(6, 5, text("Both done")),
            line(7, 6, "user", json!({ "isMeta": true, "message": { "content": "Nobody said this" } })),
            line(8, 7, "user", json!({ "message": { "content": "From another chat" }, "origin": { "kind": "peer" } })),
            line(9, 8, "user", json!({ "message": { "content": "<command-name>/model</command-name><command-args>opus</command-args>" } })),
            line(10, 9, "user", json!({ "message": { "content": [{ "type": "image", "source": { "media_type": "image/png", "data": "iVBORwE=" } }, text("Look")] } })),
        ]))
        .unwrap();
        let said = ["user: Fix it", "assistant: Looking", "user: Also this", "assistant: Both done", "user: /model opus", "user: Look"];
        assert_eq!(texts(&chat), said);
        let tool = &chat[1]["parts"][1];
        assert_eq!((&tool["name"], &tool["input"]["command"], &tool["isError"]), (&json!("Bash"), &json!("ls"), &json!(false)));
        assert!(tool["output"].as_str().unwrap().len() < 5_000);
        assert!(Path::new(chat[5]["attachments"][0].as_str().unwrap()).is_file());
        assert_eq!(chat[1]["startedAt"], json!(milliseconds("2026-12-30T00:00:02Z").unwrap()));
    }

    #[test]
    fn only_the_branch_that_was_kept_shows() {
        let text = |text: &str| json!({ "type": "text", "text": text });
        let chat = read(&write(&[
            said(1, 0, "One"),
            wrote(2, 1, text("1")),
            said(3, 2, "Taken back"),
            wrote(4, 3, text("never mind")),
            said(5, 2, "Two"),
            wrote(6, 5, text("2")),
            line(7, 0, "system", json!({ "subtype": "compact_boundary", "logicalParentUuid": "00000000-0000-4000-8000-000000000006" })),
            line(8, 7, "user", json!({ "isCompactSummary": true, "message": { "content": "Summary" } })),
            said(9, 8, "Three"),
        ]))
        .unwrap();
        assert_eq!(texts(&chat), ["user: One", "assistant: 1", "user: Two", "assistant: 2", "user: Three"]);
        // With a piece missing, nothing before it is left out.
        let gap = read(&write(&[said(1, 0, "Early"), said(3, 2, "Late")])).unwrap();
        assert_eq!(texts(&gap), ["user: Early", "user: Late"]);
    }

    #[test]
    fn a_prompt_is_found_by_its_words() {
        let id = |n: u32| format!("00000000-0000-4000-8000-{n:012}");
        let brief = json!([{ "type": "text", "text": "<system-reminder>
Pace
</system-reminder>" }, { "type": "text", "text": "Goal: fish

go on" }]);
        let transcript = write(&[
            line(1, 0, "attachment", json!({ "attachment": { "type": "hook" } })),
            line(2, 1, "user", json!({ "message": { "content": brief } })),
            wrote(3, 2, json!({ "type": "text", "text": "ok" })),
            said(4, 3, "go on"),
            wrote(5, 4, json!({ "type": "text", "text": "go on" })),
            line(6, 5, "attachment", json!({ "attachment": { "type": "queued_command", "prompt": "and <system-reminder>x</system-reminder>this" } })),
            // Said and taken back.
            said(7, 5, "go on"),
            said(8, 6, "go on"),
        ]);
        let point = |prompt: u32, before: Option<u32>| Some(Point { prompt: id(prompt), before: before.map(id) });
        assert_eq!(find_prompt(&transcript, "go on", 0), point(8, Some(6)));
        assert_eq!(find_prompt(&transcript, " go on ", 1), point(4, Some(3)));
        assert_eq!(find_prompt(&transcript, "go on", 2), point(2, None));
        assert_eq!(find_prompt(&transcript, "go on", 3), None);
        assert_eq!(find_prompt(&transcript, "and this", 0), point(6, Some(5)));
        assert_eq!(find_prompt(&transcript, "ok", 0), None);
        assert_eq!(find_prompt(Path::new("nowhere"), "go on", 0), None);
    }

    #[test]
    fn helpers_keep_their_reports() {
        let send = |id: &str| json!({ "type": "tool_use", "id": id, "name": "Agent", "input": { "description": id, "subagent_type": "Explore" } });
        let note = "<task-notification>\n<tool-use-id>back</tool-use-id>\n<status>failed</status>\n<summary>s</summary>\n<result>Broke</result>\n</task-notification>";
        let chat = read(&write(&[
            said(1, 0, "Go"),
            wrote(2, 1, send("here")),
            result(3, 2, "here", "Found", json!({ "status": "completed" })),
            wrote(4, 3, send("back")),
            result(5, 4, "back", "Launched", json!({ "status": "async_launched", "isAsync": true })),
            wrote(6, 5, send("lost")),
            said(7, 6, "And?"),
            line(8, 7, "user", json!({ "message": { "content": note }, "origin": { "kind": "task-notification" } })),
        ]))
        .unwrap();
        let ends: Vec<_> = chat[1]["parts"].as_array().unwrap().iter().map(|p| (p["helper"]["outcome"].as_str(), p["output"].as_str())).collect();
        assert_eq!(ends, [(Some("completed"), Some("Found")), (Some("failed"), Some("Broke")), (Some("stopped"), Some(""))]);
        let helper = &chat[1]["parts"][1]["helper"];
        assert_eq!(helper["endedAt"].as_i64().unwrap() - helper["startedAt"].as_i64().unwrap(), 4_000);
    }

    #[test]
    fn entries_can_be_followed_one_by_one() {
        let send = json!({ "type": "tool_use", "id": "h", "name": "Agent", "input": { "description": "Look", "subagent_type": "Explore" } });
        let note = "<task-notification><tool-use-id>h</tool-use-id><status>completed</status><result>Found</result></task-notification>";
        let entries: Vec<Value> = [
            said(1, 0, "Go"),
            wrote(2, 1, send),
            result(3, 2, "h", "Launched", json!({ "isAsync": true })),
            wrote(4, 3, json!({ "type": "text", "text": "On it" })),
            line(5, 4, "attachment", json!({ "attachment": { "type": "queued_command", "prompt": note, "origin": { "kind": "task-notification" } } })),
        ]
        .iter()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
        let mut steps = Steps::default();
        let kinds = entries.iter().flat_map(|entry| steps.read(entry)).map(|event| json!(event)["type"].as_str().unwrap().to_string());
        assert_eq!(kinds.collect::<Vec<_>>(), ["toolCall", "helperStarted", "textDelta", "helperFinished"]);
        assert_eq!(texts(&messages_of(&entries, &folder())), ["user: Go", "assistant: On it"]);
    }

    #[test]
    fn a_long_chat_keeps_its_end() {
        let long: Vec<String> = (1..=MAX_TURNS as u32 + 5).map(|i| said(i, i - 1, &i.to_string())).collect();
        let chat = read(&write(&long)).unwrap();
        assert_eq!((chat.len(), &chat[1]["parts"][0]["text"]), (MAX_TURNS + 1, &json!("6")));
        assert!(texts(&chat)[0].contains("latest part"));
        assert_eq!(read(&write(&[])).unwrap().len(), 1);
    }

    #[test]
    fn chats_are_found_in_the_app_and_the_terminal() {
        let (app, config) = (folder(), folder());
        let place = config.join("projects").join("C--my-game");
        fs::create_dir_all(&place).unwrap();
        fs::create_dir_all(app.join("account/org")).unwrap();
        for id in ["s1", "s2", "s3"] {
            fs::write(place.join(format!("{id}.jsonl")), "").unwrap();
        }
        let entry = |id: &str, session: &str| {
            let entry = json!({
                "sessionId": id, "cliSessionId": session, "cwd": "C:\\my game", "title": "Boats", "lastActivityAt": 5,
                "model": "claude-opus-5-6", "effort": "xhigh", "permissionMode": "default", "isArchived": false, "isStarred": id == "local_a",
            });
            fs::write(app.join(format!("account/org/{id}.json")), entry.to_string()).unwrap();
        };
        entry("local_a", "s1");
        entry("local_gone", "nowhere");
        fs::write(app.join("account/org/local_broken.json"), "{").unwrap();
        let typed = |session: &str, display: &str, time: i64| {
            json!({ "display": display, "timestamp": time, "project": "C:\\my game", "sessionId": session }).to_string()
        };
        let history = [typed("s1", "Known already", 1), typed("s2", "/model", 2), typed("s2", "Fix the sails", 3), typed("s2", "More", 4), typed("s3", "/exit", 5)];
        fs::write(config.join("history.jsonl"), history.join("\n")).unwrap();

        let mut finder = Finder { app: app.clone(), configs: vec![config], seen: HashMap::new() };
        let found = finder.find();
        let seen: Vec<_> = found.iter().map(|p| (p.key.as_str(), p.title.as_str(), p.updated_at, p.effort.as_str(), p.mode.as_str())).collect();
        assert_eq!(seen, [("local_a", "Boats", 5, "xhigh", "manual"), ("s2", "Fix the sails", 4, "default", "manual")]);
        assert_eq!((found[0].pinned, found[1].pinned), (true, false));
        // A file that is being written keeps what was known.
        fs::write(app.join("account/org/local_a.json"), "{ half").unwrap();
        assert_eq!(finder.find(), found);
    }

    #[test]
    fn times_are_read() {
        assert_eq!(milliseconds("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(milliseconds("2026-12-30T01:02:03.456Z"), Some(1_798_592_523_456));
        assert_eq!(milliseconds("2024-02-29T00:00:00Z"), Some(1_709_164_800_000));
        assert_eq!(milliseconds("soon"), None);
    }
}
