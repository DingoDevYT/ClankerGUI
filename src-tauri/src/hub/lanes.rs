//! Lanes: chats that work beside a main chat, at the same time. Claude starts and follows them with the
//! tools here. The app answers those itself, over the line it has to each chat's `claude` anyway.

use std::sync::Arc;

use serde_json::{Value, json};

use super::{By, Client, Draft, Hub, State};
use crate::{
    conversation::{last_words, message_text, title},
    providers::OWN_TOOLS,
    setup::{ChatSetup, QUESTIONS, usual},
    store::{Conversation, ConversationMeta},
    util::{now_ms, uuid},
};

/// How many lanes of one chat may be at work at once, so that the PC stays usable.
const MAX_AT_WORK: usize = 8;
/// How much of a lane's words another chat gets to read, in letters.
const MAX_REPORT: usize = 6_000;
const MAX_READ: usize = 16_000;
const MAX_GLIMPSE: usize = 300;
const LATEST_STEPS: usize = 8;

const FOR_MAIN: &str = "\
Lanes are chats of their own that work at the same time as this one. The user sees them below this chat in the list, can \
follow each one live and can write to it. “Lane”, “lane session”, “another session beside this one” and the like all mean \
start_lane.

Start lanes when the user asks for them or agreed to work that way. For a part of your own work whose result only you need, \
a sub-agent is the better choice.

start_lane(title, prompt, report_back), list_lanes(), read_lane(lane), message_lane(lane, message, report_back), \nstop_lane(lane), where lane is its title.

- A lane works in this chat's folder, with its account, model and permissions, and knows nothing of what was said here. \
Put everything it needs in its prompt.
- Two chats that change the same files get in each other's way. Give each lane files of its own, or tell it to work in a git \
worktree of its own.
- With report_back you are told here when it is done. Do not wait for it or keep looking: end your turn when there is \
nothing else to do, and the report wakes you.";

/// The first `most` letters of a text.
fn clip(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.into(),
    }
}

fn given<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args[key].as_str().map(str::trim).filter(|text| !text.is_empty())
}

fn tools() -> Value {
    let text = |about: &str| json!({ "type": "string", "description": about });
    let choice = |about: &str| json!({ "type": "boolean", "description": about });
    let lane = || text("The lane's title, or its id if two have the same title.");
    let report = || choice("True to be told here how this ends. False when the user takes it from there.");
    let tool = |name: &str, about: &str, reads: bool, properties: Value, required: &[&str]| {
        let schema = json!({ "type": "object", "properties": properties, "required": required });
        json!({ "name": name, "description": about, "inputSchema": schema, "annotations": { "readOnlyHint": reads } })
    };
    json!([
        tool(
            "start_lane",
            "Starts a lane: a chat of its own that works beside this one from now on. Returns at once.",
            false,
            json!({
                "title": text("What the user sees in the list: two to five words that tell it from the others."),
                "prompt": text("Its first message, with all it has to know."),
                "report_back": report(),
                "model": text("Only if the user wants another model than this chat's: its name, such as claude-sonnet-5-5."),
                "effort": text("Only if the user wants another effort: low, medium, high, xhigh or max."),
            }),
            &["title", "prompt", "report_back"],
        ),
        tool("list_lanes", "Lists this chat's lanes and how each one stands.", true, json!({}), &[]),
        tool(
            "read_lane",
            "Shows what a lane was last told, its reply so far and its latest steps.",
            true,
            json!({ "lane": lane() }),
            &["lane"],
        ),
        tool(
            "message_lane",
            "Writes to a lane. One that is done starts working again.",
            false,
            json!({
                "lane": lane(),
                "message": text("What to tell it."),
                "report_back": report(),
                "cut_in": choice("For a lane at work: true has it drop the step it is on and read this at once. Otherwise it reads this after its current reply."),
            }),
            &["lane", "message", "report_back"],
        ),
        tool("stop_lane", "Stops a lane that is at work. What it did so far stays.", false, json!({ "lane": lane() }), &["lane"]),
    ])
}

impl Hub {
    /// The chat that lanes started from this one belong to: itself, unless it is a lane.
    pub(super) fn main_chat(&self, id: &str) -> Result<ConversationMeta, String> {
        let chats = self.store.list()?;
        let find = |id: &str| chats.iter().find(|chat| chat.id == id);
        let chat = find(id).ok_or("That chat no longer exists.")?;
        Ok(chat.parent.as_deref().and_then(find).unwrap_or(chat).clone())
    }

    /// Those that were put away are left out.
    fn lanes(&self, main: &str) -> Result<Vec<ConversationMeta>, String> {
        Ok(self.store.list()?.into_iter().filter(|chat| chat.parent.as_deref() == Some(main) && chat.archived_at.is_none()).collect())
    }

    /// Answers what a chat's `claude` says to the app's own tools, one message of the Model Context Protocol.
    pub(super) fn answer_tools(self: &Arc<Self>, chat: &str, message: &Value) -> Value {
        let main = self.main_chat(chat).ok().filter(|main| main.id != chat);
        let params = &message["params"];
        let result = match message["method"].as_str().unwrap_or_default() {
            "initialize" => json!({
                "protocolVersion": params["protocolVersion"],
                "capabilities": { "tools": {} },
                "serverInfo": { "name": OWN_TOOLS, "version": env!("CARGO_PKG_VERSION") },
                "instructions": main.map_or(FOR_MAIN.into(), |main| format!(
                    "This chat is a lane: it works beside the chat “{}”, in the same folder and at the same time as that chat and \
                     its other lanes. Changes you do not recognise are most likely theirs, so leave them as they are. If you were \
                     asked to report back, what you write last in your reply is passed on, so let it say by itself how things stand.",
                    main.title
                )),
            }),
            "tools/list" => json!({ "tools": if main.is_some() { json!([]) } else { tools() } }),
            "tools/call" => {
                let done = match main {
                    Some(_) => Err("This chat is a lane itself, and only its main chat has lanes.".into()),
                    None => self.use_tool(chat, params["name"].as_str().unwrap_or_default(), &params["arguments"]),
                };
                let failed = done.is_err();
                let (Ok(text) | Err(text)) = done;
                json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
            }
            _ => json!({}),
        };
        json!({ "jsonrpc": "2.0", "id": message["id"].as_i64().unwrap_or_default(), "result": result })
    }

    fn use_tool(self: &Arc<Self>, main: &str, name: &str, args: &Value) -> Result<String, String> {
        if name == "start_lane" {
            return self.start_lane(main, args);
        }
        let lanes = self.lanes(main)?;
        if name == "list_lanes" {
            let state = self.state.lock().unwrap();
            let lines = lanes.iter().map(|lane| {
                let last = self.chat(&state, &lane.id)?.messages.pop().unwrap_or_default();
                let (stands, words) = (self.standing(&state, &lane.id, &last), clip(&last_words(&last), MAX_GLIMPSE));
                Ok(format!("- “{}” ({}) {stands}. {}", lane.title, lane.id, words.replace('\n', " ")))
            });
            let lines = lines.collect::<Result<Vec<_>, String>>()?;
            return Ok(if lines.is_empty() { "This chat has no lanes yet.".into() } else { lines.join("\n") });
        }
        let wanted = given(args, "lane").unwrap_or_default();
        let lane = lanes.iter().find(|lane| lane.id == wanted).or(lanes.iter().find(|lane| lane.title == wanted));
        let ConversationMeta { id, title, .. } = lane.ok_or("This chat has no such lane. list_lanes has them all.")?;
        match name {
            "read_lane" => self.read_lane(id, title),
            "message_lane" => {
                let text = given(args, "message").ok_or("There is nothing to send.")?.into();
                let by = Some(By { chat: main.into(), report: args["report_back"] == true });
                self.send(id.clone(), Draft { text, by, ..Default::default() }, None, Client::Host)?;
                let waiting = self.state.lock().unwrap().queues.get(id).and_then(|queue| queue.last()).map(|last| last.id.clone());
                Ok(match waiting {
                    None => format!("“{title}” is at work on it."),
                    Some(item) if args["cut_in"] == true => {
                        self.send_now(id, &item);
                        format!("“{title}” reads it now.")
                    }
                    Some(_) => format!("“{title}” is at work, and reads it after its current reply."),
                })
            }
            "stop_lane" => {
                let state = &mut *self.state.lock().unwrap();
                let run = state.runs.get_mut(id).ok_or_else(|| format!("“{title}” is not at work."))?;
                // Whoever stops it knows already.
                for message in run.chat.messages.iter_mut().filter(|message| message["by"].is_object()) {
                    message["by"]["report"] = json!(false);
                }
                run.cancel.cancel();
                Ok(format!("“{title}” was told to stop."))
            }
            _ => Err("There is no such tool.".into()),
        }
    }

    /// It may do what the main chat may, and no more.
    fn start_lane(self: &Arc<Self>, main: &str, args: &Value) -> Result<String, String> {
        let prompt = given(args, "prompt").ok_or("A lane needs a prompt that says what to do.")?;
        let state = &mut *self.state.lock().unwrap();
        let night = state.overnight.as_ref().filter(|night| night["phase"] != "over");
        if night.and_then(|night| night["plan"]["chats"].as_array()).is_some_and(|chats| chats.iter().any(|chat| chat == main)) {
            return Err("Overnight mode looks after this chat, and would not stop a lane at its limits. Do it here, or with sub-agents.".into());
        }
        if self.lanes(main)?.iter().filter(|lane| state.runs.contains_key(&lane.id)).count() >= MAX_AT_WORK {
            return Err(format!("{MAX_AT_WORK} lanes are at work already, which is the most at once. Wait until one is done."));
        }
        let own = self.chat(state, main)?.meta;
        let model = given(args, "model").unwrap_or(&own.model).to_string();
        let same = if model == own.model { own.effort.clone() } else { usual() };
        let effort = given(args, "effort").map_or(same, String::from);
        // They become command line arguments, and must not pass for options.
        if model.starts_with('-') || effort.starts_with('-') {
            return Err("There is no such model or effort.".into());
        }
        let report = args["report_back"] == true;
        let id = uuid();
        let meta = ConversationMeta {
            id: id.clone(),
            title: title(given(args, "title").unwrap_or(prompt), &[]),
            model,
            effort,
            setup: own.setup.map(|setup| ChatSetup { goal: String::new(), ..setup }),
            parent: Some(main.into()),
            session_id: None,
            updated_at: now_ms(),
            pinned: false,
            icon: None,
            tint: None,
            ..own
        };
        let started = format!(
            "Started “{}” ({id}). {}",
            meta.title,
            if report { "A message here tells you once it is done." } else { "The user can follow it in the list, below this chat." }
        );
        let draft = Draft { text: prompt.into(), by: Some(By { chat: main.into(), report }), ..Default::default() };
        self.start(state, Conversation { meta, messages: vec![] }, Some(draft), None);
        Ok(started)
    }

    fn read_lane(&self, id: &str, title: &str) -> Result<String, String> {
        let state = self.state.lock().unwrap();
        let messages = self.chat(&state, id)?.messages;
        let last = |role: &str| messages.iter().rfind(|message| message["role"] == role).cloned().unwrap_or_default();
        let (told, reply) = (last("user"), last("assistant"));
        let steps = reply["parts"].as_array().into_iter().flatten().filter(|part| part["type"] == "tool" && part["parentId"].is_null());
        let steps: Vec<String> = steps
            .map(|step| format!("- {} {}", step["name"].as_str().unwrap_or_default(), clip(&step["input"].to_string(), MAX_GLIMPSE)))
            .collect();
        Ok(format!(
            "“{title}” {}.\n\nIt was told last:\n{}\n\nIts reply:\n{}\n\nIts latest steps, of {}:\n{}",
            self.standing(&state, id, &reply),
            clip(&message_text(&told), MAX_REPORT),
            clip(&message_text(&reply), MAX_READ),
            steps.len(),
            steps[steps.len().saturating_sub(LATEST_STEPS)..].join("\n"),
        ))
    }

    /// How a chat stands, to go after its name. `last` is its last message.
    fn standing(&self, state: &State, id: &str, last: &Value) -> String {
        if let Some(run) = state.runs.get(id) {
            let asks: Vec<&str> = run.state.permissions.iter().filter_map(|request| request["tool"].as_str()).collect();
            let minutes = (now_ms() - run.state.started_at) / 60_000;
            return match asks.as_slice() {
                [] => format!("has been at work for {minutes} min"),
                [QUESTIONS, ..] => "waits for the user to answer a question".into(),
                asks => format!("waits for the user, who has to allow {}", asks.join(", ")),
            };
        }
        match last["error"].as_str() {
            Some(error) => format!("ran into a problem: {}", error.trim_end_matches('.')),
            None if last["summary"]["stopped"] == true => "was stopped by the user".into(),
            None if last["summary"].is_null() => "was cut off".into(),
            None => "is done".into(),
        }
    }

    /// Tells the chat that asked for it how a reply ended. `turn` is the id of its first message.
    pub(super) fn report_back(self: &Arc<Self>, state: &State, chat: &Conversation, turn: &str) {
        let Some(at) = chat.messages.iter().position(|message| message["id"] == turn) else { return };
        // What began the reply, and what was sent into it.
        let asked = chat.messages[at.saturating_sub(1)..].iter().rfind(|message| message["by"]["report"] == true);
        let (Some(to), Some(reply)) = (asked.and_then(|message| message["by"]["chat"].as_str()), chat.messages.last()) else { return };
        let ConversationMeta { id, title, .. } = &chat.meta;
        let jobs = state.background.get(id).map(|background| &background.jobs).into_iter().flatten();
        let jobs: Vec<&str> = jobs.map(|job| job.description.as_str()).collect();
        let parts = [
            Some(format!("The lane “{title}” {}.", self.standing(state, id, reply))),
            Some(clip(&last_words(reply), MAX_REPORT)).filter(|words| !words.is_empty()),
            (!jobs.is_empty()).then(|| format!("Still running in its background: {}", jobs.join(", "))),
        ];
        let text = parts.into_iter().flatten().collect::<Vec<_>>().join("\n\n");
        let draft = Draft { text, by: Some(By { chat: id.clone(), report: false }), ..Default::default() };
        let (hub, to) = (self.clone(), to.to_string());
        // The hub is locked now. Without its main chat, there is nobody left to tell.
        tokio::spawn(async move { _ = hub.send(to, draft, None, Client::Host) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        hub::{
            ServerEvent,
            tests::{hub, options, until},
        },
        providers::{Decision, ProviderEvent},
        setup::{Can, Leave},
    };

    fn call(hub: &Arc<Hub>, chat: &str, name: &str, args: Value) -> Result<String, String> {
        let message = json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": name, "arguments": args } });
        let answer = hub.answer_tools(chat, &message);
        assert_eq!(answer["id"], 4);
        let text = answer["result"]["content"][0]["text"].as_str().unwrap().to_string();
        if answer["result"]["isError"] == true { Err(text) } else { Ok(text) }
    }

    fn ended(id: &str) -> impl Fn(&ServerEvent) -> bool {
        move |event| matches!(event, ServerEvent::TurnEnded { meta, .. } if meta.id == id)
    }

    fn texts(hub: &Hub, id: &str) -> Vec<String> {
        hub.store.get(id).unwrap().messages.iter().map(message_text).collect()
    }

    fn draft(text: &str) -> Draft {
        Draft { text: text.into(), ..Default::default() }
    }

    #[tokio::test]
    async fn a_lane_works_like_its_main_chat_and_reports_back() {
        let hub = hub();
        let mut events = hub.listen();
        let setup = ChatSetup { goal: "Theirs".into(), note: "n".into(), can: Can { run: Leave::No, ..Default::default() }, ..Default::default() };
        let choices = super::super::ChatOptions { setup: Some(setup.clone()), mode: "acceptEdits".into(), account: Some(String::new()), ..options() };
        hub.send("c".into(), draft("Hi"), Some(choices), Client::Desktop).unwrap();
        until(&mut events, ended("c")).await;
        assert_eq!(call(&hub, "c", "list_lanes", json!({})).unwrap(), "This chat has no lanes yet.");

        let lane = json!({ "title": "Fix the HUD", "prompt": "ask about the HUD", "report_back": true });
        assert!(call(&hub, "c", "start_lane", lane).unwrap().contains("once it is done"));
        let meta = hub.lanes("c").unwrap().remove(0);
        assert_eq!((meta.title.as_str(), meta.mode.as_str(), meta.account.as_deref()), ("Fix the HUD", "acceptEdits", Some("")));
        assert_eq!(meta.setup, Some(ChatSetup { goal: String::new(), ..setup }));
        until(&mut events, |event| matches!(event, ServerEvent::TurnEvents { .. })).await;
        let waits = |hub: &Arc<Hub>| call(hub, "c", "list_lanes", json!({})).unwrap();
        while !waits(&hub).contains("has to allow Bash") {
            tokio::task::yield_now().await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert!(call(&hub, "c", "read_lane", json!({ "lane": "Fix the HUD" })).unwrap().contains("It was told last:\nask about the HUD"));

        // What it asks is answered by the user, and its last words wake the main chat.
        hub.answer(&meta.id, "p".into(), Decision::Allow, None, Default::default());
        until(&mut events, |event| matches!(event, ServerEvent::TurnEvents { id, events, .. }
            if id == "c" && events.iter().any(|event| matches!(event, ProviderEvent::PermissionRequest { .. })))).await;
        hub.answer("c", "p".into(), Decision::Allow, None, Default::default());
        until(&mut events, ended("c")).await;
        let said = texts(&hub, "c");
        assert_eq!(said[2], "The lane “Fix the HUD” is done.\n\nask about the HUD");
        assert_eq!(hub.store.get("c").unwrap().messages[2]["by"], json!({ "chat": meta.id, "report": false }));
        assert_eq!(hub.store.get(&meta.id).unwrap().messages[0]["by"], json!({ "chat": "c", "report": true }));

        // What the user has to say to it is between the two of them.
        hub.send(meta.id.clone(), draft("Thanks"), None, Client::Desktop).unwrap();
        until(&mut events, ended(&meta.id)).await;
        // Asked again it reports again, also when it fails.
        let more = json!({ "lane": meta.id, "message": "now fail", "report_back": true });
        assert!(call(&hub, "c", "message_lane", more).unwrap().contains("is at work on it"));
        until(&mut events, ended("c")).await;
        assert_eq!(texts(&hub, "c")[4..5], ["The lane “Fix the HUD” ran into a problem: It broke.\n\nnow fail"]);
        assert_eq!(texts(&hub, "c").len(), 6);
    }

    #[tokio::test]
    async fn a_lane_at_work_can_be_told_more_and_stopped() {
        let hub = hub();
        let mut events = hub.listen();
        hub.send("c".into(), draft("Hi"), Some(options()), Client::Desktop).unwrap();
        until(&mut events, ended("c")).await;
        let start = |title: &str| call(&hub, "c", "start_lane", json!({ "title": title, "prompt": "wait", "report_back": true }));
        start("One").unwrap();
        let tell = |cut_in: bool, text: &str| call(&hub, "c", "message_lane", json!({ "lane": "One", "message": text, "report_back": true, "cut_in": cut_in }));
        assert!(tell(false, "later").unwrap().contains("after its current reply"));
        assert!(tell(true, "enough").unwrap().contains("reads it now"));
        // Both replies report: the one that was cut into, and the one to what waited.
        until(&mut events, ended("c")).await;
        until(&mut events, ended("c")).await;
        let said = texts(&hub, "c");
        assert_eq!((said[2].as_str(), said[4].as_str()), ("The lane “One” is done.\n\nenough", "The lane “One” is done.\n\nlater"));

        // Whoever stops a lane is not told that it stopped.
        start("Two").unwrap();
        until(&mut events, |event| matches!(event, ServerEvent::TurnEvents { .. })).await;
        let two = hub.lanes("c").unwrap().into_iter().find(|lane| lane.title == "Two").unwrap().id;
        call(&hub, "c", "stop_lane", json!({ "lane": "Two" })).unwrap();
        until(&mut events, ended(&two)).await;
        assert!(call(&hub, "c", "stop_lane", json!({ "lane": "Two" })).unwrap_err().contains("not at work"));
        assert!(call(&hub, "c", "list_lanes", json!({})).unwrap().contains("was stopped"));
        assert_eq!(texts(&hub, "c").len(), 6);

        for n in 0..MAX_AT_WORK {
            start(&format!("Busy {n}")).unwrap();
        }
        assert!(start("One too many").unwrap_err().contains("the most at once"));
    }

    #[tokio::test]
    async fn only_a_main_chat_starts_lanes_and_never_overnight() {
        let hub = hub();
        let mut events = hub.listen();
        hub.send("c".into(), draft("Hi"), Some(options()), Client::Desktop).unwrap();
        until(&mut events, ended("c")).await;
        let lane = |chat: &str, model: &str| call(&hub, chat, "start_lane", json!({ "title": "L", "prompt": "hi", "report_back": false, "model": model }));
        assert!(lane("c", "--resume").unwrap_err().contains("no such model"));
        lane("c", "small").unwrap();
        let first = hub.lanes("c").unwrap().remove(0);
        assert_eq!((first.model.as_str(), first.effort), ("small", usual()));
        until(&mut events, ended(&first.id)).await;

        let list = |chat: &str| hub.answer_tools(chat, &json!({ "method": "tools/list" }))["result"]["tools"].as_array().unwrap().len();
        let told = |chat: &str| hub.answer_tools(chat, &json!({ "method": "initialize", "params": {} }))["result"]["instructions"].to_string();
        assert_eq!((list("c"), list(&first.id)), (5, 0));
        assert!(told("c").contains("start_lane") && told(&first.id).contains("beside the chat “Hi”"));
        // Claude Code cuts longer ones off.
        assert!(FOR_MAIN.len() < 2000);
        assert!(lane(&first.id, "").is_err());

        // One that the user starts from a lane stands beside it.
        let beside = super::super::ChatOptions { parent: Some(first.id.clone()), ..options() };
        hub.send("d".into(), draft("Me too"), Some(beside), Client::Desktop).unwrap();
        assert_eq!(hub.store.get("d").unwrap().meta.parent.as_deref(), Some("c"));
        until(&mut events, ended("d")).await;
        assert_eq!(texts(&hub, "c").len(), 2, "nobody asked for a report");

        // From a phone it may have what the main chat has, and nothing else may.
        hub.set_options("c", super::super::ChatOptions { mode: "bypassPermissions".into(), ..options() }, &Client::Desktop).unwrap();
        for (id, parent, fine) in [("e", None, false), ("f", Some("c".into()), true)] {
            let free = super::super::ChatOptions { mode: "bypassPermissions".into(), parent, ..options() };
            assert_eq!(hub.send(id.into(), draft("Hi"), Some(free), Client::Phone("p".into())).is_ok(), fine);
        }
        until(&mut events, ended("f")).await;

        hub.show_overnight(Some(json!({ "phase": "running", "plan": { "chats": ["c"] } })));
        assert!(lane("c", "").unwrap_err().contains("Overnight"));
        hub.show_overnight(None);

        // A lane whose main chat is gone is a chat like any other.
        hub.delete("c").await.unwrap();
        assert_eq!(list(&first.id), 5);
    }
}
