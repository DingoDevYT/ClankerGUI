use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::Mutex,
};

use async_trait::async_trait;
use serde_json::{Value, json};
use tokio::select;

use super::{
    Catalog, Choice, CloudChange, CloudChat, CloudStatus, EventSink, FileChange, Note, Provider, ProviderEvent, ProviderInfo, ProviderStatus, SentFile,
    TurnControl, TurnRequest, TurnSummary,
};
use crate::store::Settings;

/// Repeats the prompt, for tests. Words in the prompt make it do more: "ask" waits for
/// permission and repeats why it was refused or what was answered, "wait" repeats notes until one says "enough" or it is stopped, "edit" changes
/// a file and "fail" fails.
pub struct FakeProvider;

pub const EDITED: &str = r"C:\work\page.html";

#[async_trait]
impl Provider for FakeProvider {
    fn info(&self) -> ProviderInfo {
        let modes = ["manual", "acceptEdits", "bypassPermissions"];
        ProviderInfo {
            id: "fake",
            name: "Fake",
            available: true,
            cloud: false,
            modes: modes.map(|id| Choice::new(id, id, "")).into(),
        }
    }

    async fn status(&self, _settings: &Settings) -> ProviderStatus {
        ProviderStatus { ready: true, ..Default::default() }
    }

    async fn catalog(&self, _settings: &Settings, _cwd: &Path) -> Result<Catalog, String> {
        Ok(Catalog::default())
    }

    async fn run_turn(
        &self,
        _settings: &Settings,
        request: TurnRequest,
        events: EventSink,
        mut control: TurnControl,
    ) -> Result<TurnSummary, String> {
        let says = |word| request.prompt.contains(word);
        let stopped = Ok(TurnSummary { stopped: true, ..Default::default() });
        events(ProviderEvent::Session { session_id: "s1".into() });
        for word in request.prompt.split_inclusive(' ') {
            events(ProviderEvent::TextDelta { text: word.into(), parent_id: None });
        }
        if says("edit") {
            let id = String::from("e");
            let input = Some(json!({}));
            events(ProviderEvent::ToolCall { id: id.clone(), name: "Edit".into(), parent_id: None, input });
            let change = Some(FileChange { path: EDITED.into(), created: true, hunks: vec![] });
            events(ProviderEvent::ToolResult { id, output: String::new(), is_error: false, change, media: vec![], files: vec![] });
        }
        if says("ask") {
            events(ProviderEvent::PermissionRequest {
                id: "p".into(),
                tool_id: None,
                tool: "Bash".into(),
                input: json!({}),
                reason: None,
                always_label: None,
            });
            select! {
                _ = control.cancel.cancelled() => return stopped,
                Some(reply) = control.replies.recv() => {
                    events(ProviderEvent::PermissionClosed { id: reply.request_id });
                    let text = reply.message.unwrap_or_else(|| reply.answers.into_values().collect());
                    events(ProviderEvent::TextDelta { text, parent_id: None });
                }
            }
        }
        if says("wait") {
            loop {
                select! {
                    _ = control.cancel.cancelled() => return stopped,
                    Some(picked) = control.changes.recv() => events(ProviderEvent::ModeChanged { mode: picked.mode }),
                    Some(Note { id: Some(id), text, .. }) = control.notes.recv() => {
                        events(ProviderEvent::Heard { id, text: text.clone() });
                        events(ProviderEvent::TextDelta { text: text.clone(), parent_id: None });
                        if text.contains("enough") {
                            return Ok(TurnSummary::default());
                        }
                    }
                }
            }
        }
        if says("fail") {
            return Err("It broke.".into());
        }
        Ok(TurnSummary::default())
    }
}

type Clouds = BTreeMap<String, (CloudStatus, i64, Vec<&'static str>)>;

/// Chats in a cloud that a test can change: how each stands, when it last changed and what was said.
#[derive(Default)]
pub struct FakeCloud {
    chats: Mutex<Clouds>,
    archived: Mutex<Vec<String>>,
    pub heard: Mutex<Vec<String>>,
}

impl FakeCloud {
    pub fn change(&self, change: impl FnOnce(&mut Clouds)) {
        change(&mut self.chats.lock().unwrap());
    }

    fn all(&self) -> Vec<CloudChat> {
        let chat = |(id, (status, updated_at, _)): (&String, &(CloudStatus, i64, Vec<&str>))| CloudChat {
            id: id.clone(),
            title: format!("Chat {id}"),
            updated_at: *updated_at,
            pinned: false,
            model: "m".into(),
            effort: "default".into(),
            status: *status,
            repository: None,
            branch: None,
            link: String::new(),
            archived: self.archived.lock().unwrap().contains(id),
            // Such as "one-lane".
            parent: id.split_once('-').map(|(main, _)| main.into()),
        };
        self.chats.lock().unwrap().iter().map(chat).collect()
    }
}

#[async_trait]
impl Provider for FakeCloud {
    fn info(&self) -> ProviderInfo {
        ProviderInfo { id: "fake-cloud", name: "Fake cloud", available: true, cloud: true, modes: vec![] }
    }

    async fn status(&self, _settings: &Settings) -> ProviderStatus {
        ProviderStatus { ready: true, ..Default::default() }
    }

    async fn catalog(&self, _settings: &Settings, _cwd: &Path) -> Result<Catalog, String> {
        Ok(Catalog::default())
    }

    async fn run_turn(
        &self,
        _settings: &Settings,
        request: TurnRequest,
        events: EventSink,
        _control: TurnControl,
    ) -> Result<TurnSummary, String> {
        let following = request.prompt.is_empty();
        let text = if following { ", followed".into() } else { request.prompt };
        events(ProviderEvent::TextDelta { text, parent_id: None });
        self.change(|chats| {
            for (status, _, said) in chats.values_mut().filter(|chat| chat.0 == CloudStatus::Working) {
                *status = CloudStatus::Idle;
                *said.last_mut().unwrap() = "Working, followed";
            }
        });
        Ok(TurnSummary::default())
    }

    async fn cloud_chats(&self, _settings: &Settings, _account: &str) -> Result<Vec<CloudChat>, String> {
        Ok(self.all())
    }

    async fn cloud_chat(
        &self,
        _settings: &Settings,
        _account: &str,
        id: &str,
        known: Option<i64>,
        _images: &Path,
    ) -> Result<(CloudChat, Option<Vec<Value>>), String> {
        let chat = self.all().into_iter().find(|chat| chat.id == id).ok_or("It is gone.")?;
        let said = self.chats.lock().unwrap()[id].2.clone();
        let messages = said.iter().map(|text| json!({ "id": text, "role": "assistant", "parts": [{ "type": "text", "text": text }] }));
        let new = known != Some(chat.updated_at);
        Ok((chat, new.then(|| messages.collect())))
    }

    /// Only "lost" does not arrive.
    async fn fetch_files(&self, _settings: &Settings, _account: &str, files: &[SentFile], folder: &Path) -> Result<HashMap<String, PathBuf>, String> {
        let mut places = HashMap::new();
        for id in files.iter().filter_map(|file| file.id.clone()) {
            self.heard.lock().unwrap().push(format!("fetched {id}"));
            if id != "lost" {
                let path = folder.join(format!("{id}.png"));
                std::fs::write(&path, "png").unwrap();
                places.insert(id, path);
            }
        }
        Ok(places)
    }

    async fn change_cloud_chat(&self, _settings: &Settings, _account: &str, id: &str, change: CloudChange<'_>) -> Result<(), String> {
        self.heard.lock().unwrap().push(match change {
            CloudChange::Title(title) => format!("{id}: called {title}"),
            CloudChange::Pinned(pinned) => format!("{id}: pinned {pinned}"),
            CloudChange::Archived(archived) => {
                let mut all = self.archived.lock().unwrap();
                all.retain(|other| other != id);
                all.extend(archived.then(|| id.to_string()));
                format!("{id}: archived {archived}")
            }
        });
        Ok(())
    }
}
