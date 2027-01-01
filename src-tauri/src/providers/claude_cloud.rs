//! Chats that run in Claude's cloud. Claude Code reads and writes them with its own sign-in, so
//! this app never holds a key: one `claude` per account answers questions about them for as long
//! as there are any, and each message goes out through `claude -p --cloud`.

use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::Mutex as StdMutex,
    time::Duration,
};

use async_trait::async_trait;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    select,
    sync::{mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel}, oneshot},
    task::spawn_blocking,
    time::{Instant, sleep, timeout},
};

use super::{
    Catalog, CloudChange, CloudChat, CloudStatus, EventSink, Note, Provider, ProviderEvent, ProviderInfo, ProviderStatus, Resume, SentFile,
    TurnControl, TurnRequest, TurnSummary,
    claude_cli::{NOT_FOUND, command, content_text, find_claude},
    claude_past::{Steps, messages_of, milliseconds},
};
use crate::{
    accounts,
    setup::usual,
    store::Settings,
    util::{move_into, now_ms, uuid},
};

const ANSWER_LIMIT: Duration = Duration::from_secs(40);
const SAY_LIMIT: Duration = Duration::from_secs(90);
/// How long the reader of an account waits for another question before it closes.
const IDLE_LIMIT: Duration = Duration::from_secs(75);
/// How long a chat may take to begin answering, since its computer may have to start first.
const START_LIMIT: Duration = Duration::from_secs(180);
/// The same when nothing was sent from here, so it may be done already.
const FOLLOW_LIMIT: Duration = Duration::from_secs(10);
const LOOK_EVERY: Duration = Duration::from_secs(2);
/// After the first minute of a reply.
const LOOK_LATER: Duration = Duration::from_secs(4);
/// How often in a row looking may fail, such as while the internet is gone.
const MAX_FAILURES: u32 = 15;
const MAX_PAGES: usize = 40;
/// Entries at once: many for what was there already, few for what is new, as the last page comes again each time.
const ALL: usize = 1000;
const FEW: usize = 50;
/// Claude Code passes no larger file on, and takes this many at once.
const LARGEST: u64 = 36_700_160;
const AT_ONCE: usize = 16;
const FETCH_LIMIT: Duration = Duration::from_secs(15 * 60);
const NO_ANSWER: &str = "Claude Code could not reach your cloud sessions.";

const TALK: [&str; 6] = ["--print", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"];
/// Nothing is kept, and nothing of the owner's starts along with it.
const QUICK: [&str; 4] = ["--no-session-persistence", "--strict-mcp-config", "--settings", r#"{"disableAllHooks":true}"#];

type Question = (Value, oneshot::Sender<Value>);

#[derive(Default)]
pub struct ClaudeCloudProvider {
    /// By account.
    readers: StdMutex<HashMap<String, UnboundedSender<Question>>>,
}

fn claude(settings: &Settings, account: &str, args: &[&str]) -> Result<Command, String> {
    let mut command = accounts::about(command(&find_claude(settings).ok_or(NOT_FOUND)?), account);
    // A folder without instructions of its own.
    command.current_dir(env::temp_dir()).args(args);
    Ok(command)
}

/// Passes questions on to Claude Code, until there are none for a while.
async fn answer(mut child: Child, mut questions: UnboundedReceiver<Question>) {
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else { return };
    let mut lines = BufReader::new(stdout).lines();
    let mut waiting: HashMap<String, oneshot::Sender<Value>> = HashMap::new();
    for number in 0_u64.. {
        select! {
            question = questions.recv() => {
                let Some((request, asker)) = question else { return };
                let id = number.to_string();
                let line = format!("{}\n", json!({ "type": "control_request", "request_id": id, "request": request }));
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    return;
                }
                waiting.insert(id, asker);
            }
            line = lines.next_line() => {
                let Ok(Some(line)) = line else { return };
                let message: Value = serde_json::from_str(&line).unwrap_or_default();
                let said = &message["response"];
                if let Some(asker) = said["request_id"].as_str().and_then(|id| waiting.remove(id)) {
                    let _ = asker.send(said.clone());
                }
            }
            _ = sleep(IDLE_LIMIT), if waiting.is_empty() => return,
        }
    }
}

/// An id goes on the command line, so it has to look like one.
fn is_id(id: &str) -> bool {
    id.starts_with("session_") && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn address(id: &str) -> String {
    format!("https://claude.ai/code/{id}")
}

/// None for one that runs on a PC and is only controlled from elsewhere.
fn read_chat(row: &Value) -> Option<CloudChat> {
    let text = |key: &str| row[key].as_str().filter(|text| !text.is_empty()).map(String::from);
    let id = text("id").filter(|id| is_id(id))?;
    if row["environment_kind"] == "bridge" {
        return None;
    }
    let time = ["last_event_at", "updated_at", "created_at"].into_iter().find_map(text);
    Some(CloudChat {
        link: address(&id),
        title: text("title").unwrap_or_else(|| "Untitled session".into()),
        updated_at: time.as_deref().and_then(milliseconds).unwrap_or_default(),
        pinned: row["pinned"] == true,
        model: text("model").unwrap_or_else(usual),
        effort: text("effort_level").unwrap_or_else(usual),
        status: match row["status"].as_str().unwrap_or_default() {
            "running" | "pending" => CloudStatus::Working,
            "requires_action" => CloudStatus::Asking,
            "failed" => CloudStatus::Failed,
            _ => CloudStatus::Idle,
        },
        repository: row["repository"]["name"].as_str().map(String::from),
        branch: text("current_branch").or_else(|| text("branch")),
        archived: row["status"] == "archived",
        parent: text("parent_session_id").filter(|_| row["detached_from_parent_at"].is_null()),
        id,
    })
}

/// The files a message was given, as Claude Code names them: `@"C:\…\4cb9b085-report.md"`.
fn named_files(text: &str) -> Vec<PathBuf> {
    text.split("@\"").skip(1).filter_map(|rest| Some(PathBuf::from(rest.split_once('"')?.0))).collect()
}

/// Which of these a file is. What is in it tells for sure; its name begins with the first part of the id.
fn whose(path: &Path, files: &[SentFile]) -> Option<String> {
    let hash = fs::read(path).ok().map(|bytes| Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect::<String>())?;
    let same = files.iter().find(|file| file.sha256.as_deref() == Some(&hash));
    let name = path.file_name()?.to_str()?;
    let named = || files.iter().find(|file| file.sha256.is_none() && file.id.as_ref().is_some_and(|id| name.starts_with(&id[..8])));
    same.or_else(named)?.id.clone()
}

/// The end of a transcript, and what is known of it already.
#[derive(Default)]
struct Tail {
    cursor: Option<String>,
    seen: HashSet<String>,
}

impl ClaudeCloudProvider {
    fn reader(&self, settings: &Settings, account: &str) -> Result<UnboundedSender<Question>, String> {
        let mut readers = self.readers.lock().unwrap();
        if let Some(reader) = readers.get(account).filter(|reader| !reader.is_closed()) {
            return Ok(reader.clone());
        }
        let mut command = claude(settings, account, &[&TALK[..], &QUICK].concat())?;
        let child = command.stderr(Stdio::null()).spawn().map_err(|e| format!("Could not start Claude Code: {e}"))?;
        let (reader, questions) = unbounded_channel();
        tokio::spawn(answer(child, questions));
        let _ = reader.send((json!({ "subtype": "initialize" }), oneshot::channel().0));
        readers.insert(account.into(), reader.clone());
        Ok(reader)
    }

    async fn ask(&self, settings: &Settings, account: &str, request: Value) -> Result<Value, String> {
        // One that was just closing takes the question with it, and then another one is started.
        for _ in 0..2 {
            let (asker, answer) = oneshot::channel();
            let _ = self.reader(settings, account)?.send((request.clone(), asker));
            let Ok(said) = timeout(ANSWER_LIMIT, answer).await.map_err(|_| "Your cloud sessions took too long to answer.")? else {
                continue;
            };
            let result = &said["response"];
            return match result["status"] == "ok" {
                true => Ok(result.clone()),
                false => Err(result["message"].as_str().or(said["error"].as_str()).unwrap_or(NO_ANSWER).into()),
            };
        }
        Err(NO_ANSWER.into())
    }

    async fn look(&self, settings: &Settings, account: &str, id: &str) -> Result<CloudChat, String> {
        let said = self.ask(settings, account, json!({ "subtype": "get_cloud_session", "session_id": id })).await?;
        read_chat(&said["session"]).ok_or_else(|| "This session is not in the cloud.".into())
    }

    /// What was added to a transcript since the last time.
    async fn news(&self, settings: &Settings, account: &str, id: &str, tail: &mut Tail, limit: usize) -> Result<Vec<Value>, String> {
        let mut news = vec![];
        for _ in 0..MAX_PAGES {
            let mut request = json!({ "subtype": "get_cloud_session_transcript", "session_id": id, "limit": limit });
            if let Some(cursor) = &tail.cursor {
                request["cursor"] = json!(cursor);
            }
            let mut page = self.ask(settings, account, request).await?;
            let entries = page["entries"].as_array_mut().map(std::mem::take).unwrap_or_default();
            news.extend(entries.into_iter().filter(|entry| match entry["uuid"].as_str() {
                Some(uuid) => tail.seen.insert(uuid.into()),
                None => false,
            }));
            match page["next_cursor"].as_str() {
                Some(next) => tail.cursor = Some(next.into()),
                None => break,
            }
        }
        Ok(news)
    }

    async fn say(&self, settings: &Settings, account: &str, id: &str, text: &str) -> Result<(), String> {
        if !is_id(id) {
            return Err("There is no such cloud session.".into());
        }
        let failed = |e: std::io::Error| format!("Could not send this to the cloud: {e}");
        // Without its own choice, this PC's instructions and settings would go along.
        let args = ["-p", "--cloud", id, "--output-format", "json", "--forward-home-settings", "false"];
        let mut child = claude(settings, account, &args)?.spawn().map_err(failed)?;
        let mut stdin = child.stdin.take().expect("stdin is piped");
        let send = async {
            stdin.write_all(text.as_bytes()).await?;
            drop(stdin);
            child.wait_with_output().await
        };
        let output = timeout(SAY_LIMIT, send).await.map_err(|_| "Sending this to the cloud took too long.")?.map_err(failed)?;
        let said: Value = serde_json::from_slice(&output.stdout).unwrap_or_default();
        if said["ok"] == true {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(said["error"].as_str().or(Some(stderr.trim()).filter(|text| !text.is_empty())).unwrap_or(NO_ANSWER).into())
    }
}

#[async_trait]
impl Provider for ClaudeCloudProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo { id: "claude-cloud", name: "Claude in the cloud", available: true, cloud: true, modes: vec![] }
    }

    async fn status(&self, _settings: &Settings) -> ProviderStatus {
        ProviderStatus { ready: true, ..Default::default() }
    }

    /// What there is to choose from is up to the session, over there.
    async fn catalog(&self, _settings: &Settings, _cwd: &Path) -> Result<Catalog, String> {
        Ok(Catalog::default())
    }

    /// Sends the prompt, if there is one, and follows the session until it has nothing left to do.
    /// Stopping only ends the following: Claude Code has no way to stop a session from here.
    async fn run_turn(
        &self,
        settings: &Settings,
        request: TurnRequest,
        events: EventSink,
        mut control: TurnControl,
    ) -> Result<TurnSummary, String> {
        let TurnRequest { account, prompt, .. } = &request;
        let Some(Resume::Own(id)) = &request.resume else {
            return Err("New cloud sessions start on claude.ai/code. They show up here by themselves.".into());
        };
        let started_at = control.turn.started_at;
        let summary = |stopped| TurnSummary { stopped, duration_ms: Some((now_ms() - started_at).max(0) as u64), ..Default::default() };
        let (mut tail, mut steps) = (Tail::default(), Steps::default());
        let before = self.news(settings, account, id, &mut tail, ALL).await?;
        let mut turns = before.iter().rev().filter(|entry| ["user", "assistant"].iter().any(|kind| entry["type"] == *kind));
        // Whether there was any sign of an answer to what was said last.
        let mut begun = prompt.is_empty() && turns.next().is_some_and(|entry| entry["type"] == "assistant");
        let mut said = !prompt.is_empty();
        if said {
            self.say(settings, account, id, prompt).await?;
        }
        let began = Instant::now();
        let mut give_up_at = began + if said { START_LIMIT } else { FOLLOW_LIMIT };
        let mut failures = 0;
        loop {
            select! {
                _ = control.cancel.cancelled() => return Ok(summary(true)),
                Some(Note { id: note, text, .. }) = control.notes.recv() => {
                    self.say(settings, account, id, &text).await?;
                    if let Some(id) = note {
                        events(ProviderEvent::Heard { id, text });
                    }
                    (begun, said, give_up_at) = (false, true, Instant::now() + START_LIMIT);
                    continue;
                }
                _ = sleep(if began.elapsed().as_secs() < 60 { LOOK_EVERY } else { LOOK_LATER }) => {}
            }
            // Its state comes first: once that says it is done, everything it did can be read.
            let look = async {
                let chat = self.look(settings, account, id).await?;
                Ok::<_, String>((chat, self.news(settings, account, id, &mut tail, FEW).await?))
            };
            let (chat, news) = match look.await {
                Ok(seen) => seen,
                Err(_) if failures < MAX_FAILURES => {
                    failures += 1;
                    continue;
                }
                Err(error) => return Err(error),
            };
            failures = 0;
            news.iter().flat_map(|entry| steps.read(entry)).for_each(|event| events(event));
            match chat.status {
                CloudStatus::Working => begun = true,
                // Only its own page can answer it.
                CloudStatus::Asking => return Ok(summary(false)),
                CloudStatus::Failed => return Err("The cloud session ran into a problem. Its page on claude.ai may say more.".into()),
                CloudStatus::Idle if begun => return Ok(summary(false)),
                CloudStatus::Idle if Instant::now() > give_up_at && !said => return Ok(summary(false)),
                CloudStatus::Idle if Instant::now() > give_up_at => return Err("The cloud session did not start to answer.".into()),
                CloudStatus::Idle => {}
            }
            // It may have answered so quickly that it was never seen at work.
            begun |= news.iter().any(|entry| entry["type"] == "assistant");
        }
    }

    async fn cloud_chats(&self, settings: &Settings, account: &str) -> Result<Vec<CloudChat>, String> {
        let (mut chats, mut seen, mut cursor) = (vec![], HashSet::new(), None::<String>);
        for _ in 0..MAX_PAGES {
            let mut request = json!({ "subtype": "list_cloud_sessions" });
            if let Some(cursor) = &cursor {
                request["cursor"] = json!(cursor);
            }
            let page = self.ask(settings, account, request).await?;
            let rows = page["sessions"].as_array().into_iter().flatten().filter_map(read_chat);
            chats.extend(rows.filter(|chat| seen.insert(chat.id.clone())));
            cursor = page["next_cursor"].as_str().map(String::from);
            if cursor.is_none() {
                return Ok(chats);
            }
        }
        // Without the rest, those that are missing would seem to be gone.
        Err("There are too many cloud sessions to list.".into())
    }

    async fn cloud_chat(
        &self,
        settings: &Settings,
        account: &str,
        id: &str,
        known: Option<i64>,
        images: &Path,
    ) -> Result<(CloudChat, Option<Vec<Value>>), String> {
        let chat = self.look(settings, account, id).await?;
        if known == Some(chat.updated_at) {
            return Ok((chat, None));
        }
        let entries = self.news(settings, account, id, &mut Tail::default(), ALL).await?;
        let images = images.to_path_buf();
        let messages = spawn_blocking(move || messages_of(&entries, &images)).await.map_err(|e| e.to_string())?;
        Ok((chat, Some(messages)))
    }

    /// A message with these files, which asks nothing, has Claude Code fetch them without any use of the plan.
    async fn fetch_files(
        &self,
        settings: &Settings,
        account: &str,
        files: &[SentFile],
        folder: &Path,
    ) -> Result<HashMap<String, PathBuf>, String> {
        if files.iter().any(|file| file.size > LARGEST) {
            return Err("Files over 35 MB can only be downloaded on claude.ai.".into());
        }
        let mut places = HashMap::new();
        for files in files.chunks(AT_ONCE) {
            let failed = |e: std::io::Error| format!("Could not fetch the files: {e}");
            let more = ["--replay-user-messages"];
            let mut child = claude(settings, account, &[&TALK[..], &QUICK, &more].concat())?.stderr(Stdio::null()).spawn().map_err(failed)?;
            let (mut stdin, stdout) = (child.stdin.take().expect("stdin is piped"), child.stdout.take().expect("stdout is piped"));
            let attached: Vec<Value> = files.iter().map(|file| json!({ "file_uuid": file.id, "file_name": file.name, "file_size": file.size })).collect();
            let message = json!({
                "type": "user", "uuid": uuid(), "shouldQuery": false, "parent_tool_use_id": null, "file_attachments": attached,
                "message": { "role": "user", "content": "Files" },
            });
            let arrival = async {
                stdin.write_all(format!("{message}\n").as_bytes()).await.map_err(failed)?;
                let mut lines = BufReader::new(stdout).lines();
                while let Some(line) = lines.next_line().await.map_err(failed)? {
                    let said: Value = serde_json::from_str(&line).unwrap_or_default();
                    if said["type"] == "user" {
                        return Ok(content_text(&said["message"]["content"]));
                    }
                }
                Err(NO_ANSWER.to_string())
            };
            let text = timeout(FETCH_LIMIT, arrival).await.map_err(|_| "Fetching the files took too long.")??;
            let (files, folder) = (files.to_vec(), folder.to_path_buf());
            let sort = move || {
                let place = |path: PathBuf| {
                    let id = whose(&path, &files)?;
                    let name = &files.iter().find(|file| file.id.as_ref() == Some(&id))?.name;
                    Some(move_into(&folder, name, &path).map(|place| (id, place)))
                };
                named_files(&text).into_iter().filter_map(place).collect::<Result<Vec<_>, String>>()
            };
            places.extend(spawn_blocking(sort).await.map_err(|e| e.to_string())??);
        }
        Ok(places)
    }

    async fn change_cloud_chat(&self, settings: &Settings, account: &str, id: &str, change: CloudChange<'_>) -> Result<(), String> {
        let mut request = json!({ "subtype": "update_cloud_session", "session_id": id });
        request["action"] = json!(match change {
            CloudChange::Title(title) => {
                request["title"] = json!(title);
                "rename"
            }
            CloudChange::Pinned(true) => "pin",
            CloudChange::Pinned(false) => "unpin",
            CloudChange::Archived(true) => "archive",
            CloudChange::Archived(false) => "unarchive",
        });
        self.ask(settings, account, request).await.map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fetched_file_is_known_by_what_is_in_it() {
        let folder = env::temp_dir().join(uuid());
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("4cb9b085-my notes.md");
        fs::write(&path, "abc").unwrap();
        let text = format!("[attachment did not arrive] @\"{}\" @\"C:\\b.txt\" Files", path.display());
        assert_eq!(named_files(&text), [path.clone(), "C:\\b.txt".into()]);
        let file = |id: &str, sha256: Option<&str>| SentFile { name: "x".into(), path: "x".into(), size: 3, id: Some(id.into()), sha256: sha256.map(String::from) };
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(whose(&path, &[file("4cb9b085-1", Some("00")), file("99999999-1", Some(abc))]).as_deref(), Some("99999999-1"));
        assert_eq!(whose(&path, &[file("4cb9b085-1", None)]).as_deref(), Some("4cb9b085-1"));
        assert_eq!(whose(&path, &[file("4cb9b085-1", Some("00"))]), None, "something else than was sent");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn only_sessions_in_the_cloud_are_listed() {
        let row = |id: &str, kind: &str, status: &str| {
            json!({ "id": id, "title": "Boats", "updated_at": "2026-12-30T00:00:00Z", "last_event_at": "1970-01-01T00:00:01.5Z",
                "environment_kind": kind, "status": status, "repository": { "owner": "sam", "name": "boats" }, "branch": "main" })
        };
        let chat = read_chat(&row("session_01Ab", "anthropic_cloud", "running")).unwrap();
        assert_eq!((chat.status, chat.updated_at, chat.link.as_str()), (CloudStatus::Working, 1_000, "https://claude.ai/code/session_01Ab"));
        assert_eq!((chat.repository.as_deref(), chat.branch.as_deref(), chat.model.as_str()), (Some("boats"), Some("main"), "default"));
        let old = read_chat(&row("session_1", "anthropic_cloud", "archived")).unwrap();
        assert_eq!((chat.archived, old.archived, old.status), (false, true, CloudStatus::Idle));
        let mut lane = row("session_2", "anthropic_cloud", "idle");
        lane["parent_session_id"] = json!("session_1");
        assert_eq!((chat.parent, read_chat(&lane).unwrap().parent), (None, Some("session_1".into())));
        lane["detached_from_parent_at"] = json!("2026-12-30T00:00:00Z");
        assert_eq!(read_chat(&lane).unwrap().parent, None, "it was let go of");
        assert_eq!(read_chat(&row("session_1", "byoc", "new word")).unwrap().status, CloudStatus::Idle);
        for (id, kind, status) in [("session_1", "bridge", "idle"), ("--resume", "byoc", "idle"), ("session_a b", "byoc", "idle")] {
            assert_eq!(read_chat(&row(id, kind, status)), None, "{id} {kind} {status}");
        }
    }
}
