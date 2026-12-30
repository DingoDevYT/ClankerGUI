use std::path::Path;

use async_trait::async_trait;
use serde_json::json;
use tokio::select;

use super::{
    Catalog, Choice, EventSink, FileChange, Note, Provider, ProviderEvent, ProviderInfo, ProviderStatus,
    TurnControl, TurnRequest, TurnSummary,
};
use crate::store::Settings;

/// Repeats the prompt, for tests. Words in the prompt make it do more: "ask" waits for
/// permission and repeats why it was refused, "wait" repeats notes until one says "enough" or it is stopped, "edit" changes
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
            events(ProviderEvent::ToolResult { id, output: String::new(), is_error: false, change, media: vec![] });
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
                    let text = reply.message.unwrap_or_default();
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
