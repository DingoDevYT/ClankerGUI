use std::path::Path;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::providers::{ProviderEvent, SentFile};

/// How far back a step can be that is still at work.
const REACH: usize = 20;

/// Adds one event to the messages of a chat. A step can end after a message that was sent in
/// between, so what belongs to a step goes to the reply that has it, and all else to the last one.
/// The same as `applyEvents` in src/lib/conversation.ts.
pub fn apply_to(messages: &mut [Value], event: &ProviderEvent) {
    let (id, parent) = match event {
        ProviderEvent::ToolCall { id, parent_id, .. } => (Some(id), parent_id.as_ref()),
        ProviderEvent::ToolResult { id, .. }
        | ProviderEvent::HelperStarted { id, .. }
        | ProviderEvent::HelperFinished { id, .. } => (Some(id), None),
        ProviderEvent::TextDelta { parent_id, .. } | ProviderEvent::ThinkingDelta { parent_id, .. } => (None, parent_id.as_ref()),
        _ => (None, None),
    };
    let has = |message: &Value| {
        let mut steps = message["parts"].as_array().into_iter().flatten().filter(|part| part["type"] == "tool");
        steps.any(|step| [id, parent].into_iter().flatten().any(|id| step["id"] == id.as_str()))
    };
    let first = messages.len().saturating_sub(REACH);
    let owner = if id.or(parent).is_some() { messages[first..].iter().rposition(has).map(|at| first + at) } else { None };
    if let Some(message) = owner.or(messages.len().checked_sub(1)).map(|at| &mut messages[at]) {
        apply_event(message, event);
    }
}

/// Adds one event to the assistant message being written. The same as `applyEvent` in
/// src/lib/conversation.ts; fixtures/events.json holds both to it.
pub fn apply_event(message: &mut Value, event: &ProviderEvent) {
    let Some(parts) = message["parts"].as_array_mut() else { return };
    match event {
        ProviderEvent::TextDelta { text, parent_id } => append(parts, "text", text, parent_id.as_deref()),
        ProviderEvent::ThinkingDelta { text, parent_id } => append(parts, "thinking", text, parent_id.as_deref()),
        ProviderEvent::ToolCall { id, name, parent_id, input } => {
            let part = match parts.iter().position(|p| is_tool(p, id)) {
                Some(index) => &mut parts[index],
                None => {
                    parts.push(json!({ "type": "tool", "id": id, "input": null }));
                    parts.last_mut().expect("just added")
                }
            };
            part["name"] = json!(name);
            part["parentId"] = json!(parent_id);
            if let Some(input) = input.as_ref().filter(|i| !i.is_null()) {
                part["input"] = input.clone();
            }
        }
        ProviderEvent::ToolResult { id, output, is_error, change, media, files } => {
            // While a helper works, its tool call only says that it was sent off.
            let done = |p: &&mut Value| p.get("helper").is_none_or(|h| !h["endedAt"].is_null());
            for part in parts.iter_mut().filter(|p| is_tool(p, id)).filter(done) {
                part["output"] = json!(output);
                part["isError"] = json!(is_error);
                part["change"] = json!(change);
                if !media.is_empty() {
                    part["media"] = json!(media);
                }
                if !files.is_empty() {
                    part["files"] = json!(files);
                }
            }
        }
        ProviderEvent::HelperStarted { id, name, kind, at } => {
            for part in parts.iter_mut().filter(|p| is_tool(p, id)) {
                part["helper"] = json!({ "name": name, "kind": kind, "startedAt": at, "endedAt": null, "outcome": null });
                part.as_object_mut().expect("parts are objects").remove("output");
            }
        }
        ProviderEvent::HelperFinished { id, outcome, report, at } => {
            for part in parts.iter_mut().filter(|p| is_tool(p, id)) {
                part["output"] = json!(report);
                part["isError"] = json!(outcome == "failed");
                if let Some(helper) = part.get_mut("helper") {
                    helper["endedAt"] = json!(at);
                    helper["outcome"] = json!(outcome);
                }
            }
        }
        ProviderEvent::Done { summary } => message["summary"] = json!(summary),
        ProviderEvent::Failed { message: error } => message["error"] = json!(error),
        _ => {}
    }
}

fn is_tool(part: &Value, id: &str) -> bool {
    part["type"] == "tool" && part["id"] == id
}

fn append(parts: &mut Vec<Value>, kind: &str, text: &str, parent: Option<&str>) {
    // Helpers write at the same time as the main reply, so continue the right one's last part.
    let last = parts.iter_mut().rfind(|p| p["parentId"].as_str() == parent);
    if let Some(part) = last.filter(|p| p["type"] == kind) {
        if let Value::String(old) = &mut part["text"] {
            old.push_str(text);
        }
        return;
    }
    let start = text.trim_start();
    if start.is_empty() {
        return;
    }
    let mut part = json!({ "type": kind, "text": start });
    if let Some(parent) = parent {
        part["parentId"] = json!(parent);
    }
    parts.push(part);
}

/// The text of a message, without what its helpers wrote.
pub fn message_text(message: &Value) -> String {
    let parts = message["parts"].as_array().into_iter().flatten();
    let texts = parts.filter(|p| p["type"] == "text" && p["parentId"].is_null());
    texts.filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n\n")
}

/// What a reply ends with, after the steps it took.
pub fn last_words(message: &Value) -> String {
    let parts = message["parts"].as_array().into_iter().flatten();
    let last = parts.rev().find(|part| part["type"] == "text" && part["parentId"].is_null());
    last.and_then(|part| part["text"].as_str()).unwrap_or_default().trim().into()
}

pub fn has_attachment(message: &Value, path: &str) -> bool {
    message["attachments"].as_array().is_some_and(|a| a.iter().any(|p| p == path))
}

pub fn has_sent(message: &Value, path: &str) -> bool {
    sent_files(std::slice::from_ref(message)).any(|file| file.path == path)
}

pub fn has_change(message: &Value, path: &str) -> bool {
    message["parts"].as_array().is_some_and(|p| p.iter().any(|p| p["change"]["path"] == path))
}

/// The files handed over in these messages.
pub fn sent_files(messages: &[Value]) -> impl Iterator<Item = SentFile> {
    let parts = messages.iter().flat_map(|message| message["parts"].as_array().into_iter().flatten());
    let files = parts.flat_map(|part| part["files"].as_array().into_iter().flatten());
    files.filter_map(|file| SentFile::deserialize(file).ok())
}

pub fn is_image(path: &str) -> bool {
    let extension = Path::new(path).extension().and_then(|e| e.to_str()).unwrap_or_default();
    ["png", "jpg", "jpeg", "gif", "webp"].contains(&extension.to_ascii_lowercase().as_str())
}

/// Names a chat after its first message.
pub fn title(text: &str, attachments: &[String]) -> String {
    let line = text.trim().lines().next().unwrap_or_default();
    if line.is_empty() {
        let path = attachments.first().map(String::as_str).unwrap_or_default();
        return Path::new(path).file_name().map_or(path.into(), |n| n.to_string_lossy().into());
    }
    match line.char_indices().nth(60) {
        Some((end, _)) => format!("{}…", line[..end].trim_end()),
        None => line.trim_end().into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    #[serde(bound(deserialize = "'de: 'static"))]
    struct Case {
        name: String,
        events: Vec<ProviderEvent>,
        #[serde(flatten)]
        expected: serde_json::Map<String, Value>,
    }

    #[test]
    fn events_change_a_message_as_the_fixtures_say() {
        let cases: Vec<Case> = serde_json::from_str(include_str!("../../fixtures/events.json")).unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let mut message = json!({ "id": "m", "role": "assistant", "parts": [] });
            let mut expected = message.clone();
            expected.as_object_mut().unwrap().extend(case.expected);
            case.events.iter().for_each(|event| apply_event(&mut message, event));
            assert_eq!(message, expected, "{}", case.name);
        }
    }

    #[test]
    fn a_step_ends_in_the_reply_that_began_it() {
        let step = json!({ "type": "tool", "id": "t", "name": "Bash", "parentId": null, "input": {} });
        let reply = |id: &str, parts: Value| json!({ "id": id, "role": "assistant", "parts": parts });
        let mut messages = [reply("a", json!([step])), json!({ "id": "u", "role": "user", "parts": [] }), reply("b", json!([]))];
        let result = ProviderEvent::ToolResult { id: "t".into(), output: "ok".into(), is_error: false, change: None, media: vec![], files: vec![] };
        let text = |parent: Option<&str>| ProviderEvent::TextDelta { text: "hi".into(), parent_id: parent.map(String::from) };
        for event in [result, text(Some("t")), text(None)] {
            apply_to(&mut messages, &event);
        }
        assert_eq!((&messages[0]["parts"][0]["output"], &messages[0]["parts"][1]["text"]), (&json!("ok"), &json!("hi")));
        assert_eq!(messages[2]["parts"], json!([{ "type": "text", "text": "hi" }]));
        apply_to(&mut [], &text(None));
    }

    #[test]
    fn chats_are_named_after_their_first_message() {
        assert_eq!(title("  Fix it\nplease", &[]), "Fix it");
        assert_eq!(title(&format!("{} b", "é".repeat(59)), &[]), format!("{}…", "é".repeat(59)));
        assert_eq!(title(" ", &["C:\\work\\plan.png".into()]), "plan.png");
    }
}
