use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    ffi::c_void,
    fs,
    path::{Path, PathBuf},
    ptr,
    sync::{Arc, Mutex, mpsc},
    thread,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    select,
    time::{MissedTickBehavior, interval, timeout},
};
use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};

use crate::{
    accounts,
    allowance::Allowance,
    hub::{Client, Draft, Hub, ServerEvent},
    providers::{Decision, ProviderEvent, claude_cli, claude_past},
    report::{self, Report, ReportChat, Reports, own_parts, write_file},
    util::now_ms,
};

const SECOND: i64 = 1000;
const MINUTE: i64 = 60 * SECOND;
const CHECK_EVERY: Duration = Duration::from_secs(5);
const READ_EVERY: i64 = 10 * MINUTE;
const READ_EVERY_NEAR: i64 = 5 * MINUTE;
/// Claude stops answering for a while when it is asked for the usage too often.
const ASK_AGAIN: i64 = 4 * MINUTE;
/// How many points below the limit counts as near it.
const NEAR: f64 = 3.0;
/// Not knowing the usage for this long counts as having reached the limit.
const BLIND_LIMIT: i64 = 30 * MINUTE;
const WRAP_UP: i64 = 5 * MINUTE;
const RETRY_AFTER: [i64; 2] = [MINUTE, 5 * MINUTE];
const MAX_NUDGES: u32 = 3;
const FINISHED: &str = "OVERNIGHT FINISHED";
const OPENING: &str = "I'm going to bed";
const NUDGE: &str = "I'm still asleep. If anything useful is left from tonight's work, carry on with it now. \
    If nothing is, say so and end with a line containing only OVERNIGHT FINISHED.";
const CARRY_ON: &str = "I'm still asleep. Your last reply was cut off, so check what state things are in and carry on \
    from there. When nothing useful is left, end with a line containing only OVERNIGHT FINISHED.";
const ASLEEP: &str = "I'm asleep, so nobody can answer this. If it is a question, take the option you would recommend \
    and note it. If it needs permission, find another way that needs none, or leave this part, note it for the morning \
    and carry on with the rest.";
const ES_CONTINUOUS: u32 = 0x8000_0000;
const ES_SYSTEM_REQUIRED: u32 = 1;

#[link(name = "kernel32")]
unsafe extern "system" {
    fn SetThreadExecutionState(flags: u32) -> u32;
    fn FileTimeToSystemTime(file: *const FILETIME, system: *mut SYSTEMTIME) -> i32;
    fn SystemTimeToFileTime(system: *const SYSTEMTIME, file: *mut FILETIME) -> i32;
    fn SystemTimeToTzSpecificLocalTime(zone: *const c_void, utc: *const SYSTEMTIME, local: *mut SYSTEMTIME) -> i32;
}

const NO_USAGE: &str =
    "Your usage could not be read just now, so a usage limit could not be kept. Try again, or set only a stop time.";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub id: String,
    pub percent: f64,
    pub resets_at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct UsageLimit {
    window: String,
    percent: f64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
enum WhenAsked {
    Skip,
    Wait,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    chats: Vec<String>,
    usage_limit: Option<UsageLimit>,
    stop_at: Option<i64>,
    note: String,
    when_asked: WhenAsked,
    pace: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum ChatState {
    Working,
    Finished,
    Waiting,
    Paused,
    Stopped,
    Failed,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Running,
    WrappingUp,
    Over,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Time,
    Usage,
    Finished,
    Owner,
}

/// What clients see; see `OvernightState` in src/lib/types.ts.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct State {
    plan: Plan,
    started_at: i64,
    phase: Phase,
    ended_at: Option<i64>,
    reason: Option<Reason>,
    usage: Vec<UsageWindow>,
    usage_at_start: Vec<UsageWindow>,
    chats: BTreeMap<String, ChatState>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Track {
    earlier_pace: String,
    /// The first message that belongs to this night.
    from: usize,
    /// Whether the good-night message has reached the chat. While queued it can still be lost.
    told: bool,
    /// Nudges since the last turn that got something done.
    nudges: u32,
    failures: u32,
    resume_at: Option<i64>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Night {
    state: State,
    tracks: BTreeMap<String, Track>,
    wrap_up_ends: Option<i64>,
}

pub struct ChatInfo {
    pub title: String,
    pub pace: String,
    pub running: bool,
}

/// What the night needs from the rest of the app.
pub trait Host: Send + Sync {
    fn chats(&self) -> BTreeMap<String, ChatInfo>;
    fn messages(&self, chat: &str) -> Vec<Value>;
    /// Starts a reply, or queues the message behind the one being written.
    fn say(&self, chat: &str, text: &str) -> Result<(), String>;
    /// Hands text to the reply being written, to be read at its next step.
    fn note(&self, chat: &str, text: &str);
    fn stop(&self, chat: &str);
    fn decline(&self, chat: &str, request: &str, message: &str);
    fn set_pace(&self, chat: &str, pace: &str);
    fn show(&self, state: Option<&State>);
}

pub enum Event {
    /// `prompt` is None when nobody sent anything, such as when a background task finishes.
    Started { chat: String, prompt: Option<String> },
    Ended { chat: String, reply: Value },
    Asked { chat: String, request: String },
    Answered { chat: String, request: String },
    /// A chat is getting words or tool calls from Claude.
    Answering,
    /// `rate_limit_info`, which the CLI sends as chats run.
    RateLimit(Value),
}

/// All the decisions of the night. It never reads the clock or waits, so tests can.
pub struct Engine {
    host: Arc<dyn Host>,
    file: PathBuf,
    night: Option<Night>,
    saved: String,
    /// Permission requests nobody has answered yet, by chat.
    asking: BTreeMap<String, BTreeSet<String>>,
    read_at: i64,
    blind_since: Option<i64>,
    refused_until: Option<i64>,
    /// The plan is used up and usage is being charged on top of it.
    charged_extra: bool,
    /// Set after a restart: nothing may start before the usage is known again.
    unsure: bool,
}

impl Engine {
    pub fn load(host: Arc<dyn Host>, file: PathBuf, now: i64) -> Self {
        let saved = fs::read(&file).ok().and_then(|json| serde_json::from_slice(&json).ok());
        let mut engine = Self {
            host,
            file,
            night: saved.flatten(),
            saved: String::new(),
            asking: BTreeMap::new(),
            read_at: 0,
            blind_since: None,
            refused_until: None,
            charged_extra: false,
            unsure: false,
        };
        let Some(night) = engine.night.as_mut().filter(|n| n.state.phase != Phase::Over) else {
            engine.publish();
            return engine;
        };
        // Whichever were at work and ended with the app have to be set going again.
        let chats = engine.host.chats();
        for (id, state) in &night.state.chats {
            if chats.get(id).is_some_and(|chat| chat.running) {
                continue;
            }
            if let (ChatState::Working | ChatState::Waiting, Some(track)) = (state, night.tracks.get_mut(id)) {
                track.resume_at.get_or_insert(now);
            }
        }
        let late = night.state.plan.stop_at.filter(|at| *at <= now);
        engine.unsure = night.state.plan.usage_limit.is_some();
        if late.is_some() || night.state.phase == Phase::WrappingUp {
            let reason = night.state.reason.unwrap_or(Reason::Time);
            engine.finish(reason, late.unwrap_or(now));
        }
        engine.publish();
        engine
    }

    pub fn is_on(&self) -> bool {
        self.night.is_some()
    }

    fn active(&mut self) -> Option<&mut Night> {
        self.night.as_mut().filter(|n| n.state.phase != Phase::Over)
    }

    fn publish(&mut self) {
        let json = json!(self.night).to_string();
        if json != self.saved {
            let _ = write_file(&self.file, &json);
            self.host.show(self.night.as_ref().map(|n| &n.state));
            self.saved = json;
        }
    }

    pub fn start(&mut self, plan: Plan, usage: Option<Vec<UsageWindow>>, now: i64) -> Result<(), String> {
        if self.night.is_some() {
            return Err("Overnight mode is already on.".into());
        }
        let chats = self.host.chats();
        if plan.chats.is_empty() {
            return Err("Pick at least one chat.".into());
        }
        if !plan.chats.iter().all(|id| chats.contains_key(id)) {
            return Err("One of those chats no longer exists.".into());
        }
        if !["blitz", "balanced", "quiet"].contains(&plan.pace.as_str()) {
            return Err("There is no such pace.".into());
        }
        if plan.stop_at.is_none() && plan.usage_limit.is_none() {
            return Err("Set a stop time or a usage limit first.".into());
        }
        if plan.stop_at.is_some_and(|at| at <= now) {
            return Err("That stop time has already passed.".into());
        }
        if let Some(limit) = &plan.usage_limit {
            let used = usage.iter().flatten().find(|w| w.id == limit.window).ok_or(NO_USAGE)?.percent;
            if !(limit.percent > used && limit.percent <= 100.0) {
                return Err(format!("You have already used {}%, so pick a limit between that and 100%.", used.round()));
            }
        }
        self.blind_since = usage.is_none().then_some(now);
        self.read_at = now;
        self.refused_until = None;
        self.charged_extra = false;
        self.unsure = false;

        let usage = usage.unwrap_or_default();
        let text = good_night(&plan, &usage, now);
        let (mut states, mut tracks) = (BTreeMap::new(), BTreeMap::new());
        for id in &plan.chats {
            let ChatInfo { pace, running, .. } = &chats[id];
            // A reply being written is part of the night, and so is the message it answers.
            let from = self.host.messages(id).len().saturating_sub(if *running { 2 } else { 0 });
            self.host.set_pace(id, &plan.pace);
            let state = match self.host.say(id, &text) {
                Ok(()) => ChatState::Working,
                Err(_) => ChatState::Failed,
            };
            states.insert(id.clone(), state);
            let track = Track {
                earlier_pace: pace.clone(),
                from,
                told: !running,
                nudges: 0,
                failures: 0,
                resume_at: None,
            };
            tracks.insert(id.clone(), track);
        }
        let state = State {
            plan,
            started_at: now,
            phase: Phase::Running,
            ended_at: None,
            reason: None,
            usage: usage.clone(),
            usage_at_start: usage,
            chats: states,
        };
        self.night = Some(Night { state, tracks, wrap_up_ends: None });
        for (chat, requests) in self.asking.clone() {
            requests.iter().for_each(|request| self.asked(&chat, request));
        }
        self.publish();
        Ok(())
    }

    /// Turns the mode off, and hands back the night for a report.
    pub fn end(&mut self, now: i64) -> Option<Night> {
        let mut night = self.night.take()?;
        if night.state.phase != Phase::Over {
            night.state.phase = Phase::Over;
            night.state.ended_at = Some(now);
            night.state.reason.get_or_insert(Reason::Owner);
        }
        let chats = self.host.chats();
        for (id, track) in &night.tracks {
            // A pace picked during the night stays.
            if chats.get(id).is_some_and(|c| c.pace == night.state.plan.pace) {
                self.host.set_pace(id, &track.earlier_pace);
            }
        }
        self.publish();
        Some(night)
    }

    pub fn handle(&mut self, event: Event, now: i64) {
        match event {
            // Comes many times a second, and never changes what should happen next.
            Event::Answering => return self.still_known(now),
            Event::Started { chat, prompt } => self.started(&chat, prompt.as_deref()),
            Event::Ended { chat, reply } => {
                self.asking.remove(&chat);
                self.ended(&chat, &reply, now);
            }
            Event::Asked { chat, request } => {
                self.asking.entry(chat.clone()).or_default().insert(request.clone());
                self.asked(&chat, &request);
            }
            Event::Answered { chat, request } => self.answered(&chat, &request),
            Event::RateLimit(info) => self.rate_limit(&info, now),
        }
        self.check(now);
        self.publish();
    }

    /// Called every few seconds. True when it is time to read the usage.
    pub fn tick(&mut self, now: i64) -> bool {
        self.check(now);
        self.publish();
        let last = self.read_at;
        let Some(night) = self.active() else { return false };
        let limit = night.state.plan.usage_limit.as_ref();
        let near = limit.is_some_and(|l| {
            night.state.usage.iter().any(|w| w.id == l.window && w.percent >= l.percent - NEAR)
        });
        let due = now - last >= if near { READ_EVERY_NEAR } else { READ_EVERY };
        if due {
            self.read_at = now;
        }
        due
    }

    pub fn usage_read(&mut self, reading: Option<Vec<UsageWindow>>, now: i64) {
        let Some(night) = self.active() else { return };
        let limit = night.state.plan.usage_limit.as_ref();
        // A reading without the window that has the limit says nothing about the limit.
        let shows_limit = |windows: &Vec<UsageWindow>| limit.is_none_or(|l| windows.iter().any(|w| w.id == l.window));
        match reading.filter(shows_limit) {
            Some(windows) => {
                night.state.usage = windows;
                self.blind_since = None;
                self.unsure = false;
            }
            None => {
                self.blind_since.get_or_insert(now);
            }
        }
        self.check(now);
        self.publish();
    }

    /// Every answer from Claude carries the usage, and the CLI passes it on when it has changed.
    /// So while chats are being answered, the last figure still stands.
    fn still_known(&mut self, now: i64) {
        let Some(night) = self.active() else { return };
        let limit = night.state.plan.usage_limit.as_ref();
        if limit.is_none_or(|l| night.state.usage.iter().any(|w| w.id == l.window)) {
            self.blind_since = None;
            self.read_at = now;
        }
    }

    fn rate_limit(&mut self, info: &Value, now: i64) {
        if info["status"] == "rejected" {
            self.refused_until = info["resetsAt"].as_i64().map(|s| s * SECOND);
        }
        let charged = info["isUsingOverage"] == true;
        let mut seen_limit = false;
        let Some(night) = self.active() else { return };
        for window in reported_windows(info) {
            seen_limit |= night.state.plan.usage_limit.as_ref().is_some_and(|l| l.window == window.id);
            put(&mut night.state.usage, window);
        }
        self.charged_extra |= charged;
        if seen_limit {
            self.blind_since = None;
            self.unsure = false;
            self.read_at = now;
        }
    }

    fn started(&mut self, chat: &str, prompt: Option<&str>) {
        let over = |n: &Night| n.state.phase == Phase::Over && n.state.chats.contains_key(chat);
        if prompt.is_none() && self.night.as_ref().is_some_and(over) {
            // Something left in the background woke the chat, and nobody is watching the limits now.
            return self.host.stop(chat);
        }
        let Some(night) = self.active() else { return };
        if let (Some(state), Some(track)) = (night.state.chats.get_mut(chat), night.tracks.get_mut(chat)) {
            // Also when the owner writes from a phone to a chat that had already finished.
            *state = ChatState::Working;
            track.resume_at = None;
            track.told |= prompt.is_some_and(|p| p.contains(OPENING));
        }
    }

    fn asked(&mut self, chat: &str, request: &str) {
        let host = self.host.clone();
        let Some(night) = self.active() else { return };
        let Some(state) = night.state.chats.get_mut(chat) else { return };
        match night.state.plan.when_asked {
            WhenAsked::Skip => host.decline(chat, request, ASLEEP),
            WhenAsked::Wait => *state = ChatState::Waiting,
        }
    }

    fn answered(&mut self, chat: &str, request: &str) {
        if let Some(requests) = self.asking.get_mut(chat) {
            requests.remove(request);
            if !requests.is_empty() {
                return;
            }
        }
        self.asking.remove(chat);
        let Some(night) = self.active() else { return };
        if let Some(state) = night.state.chats.get_mut(chat).filter(|s| **s == ChatState::Waiting) {
            *state = ChatState::Working;
        }
    }

    fn ended(&mut self, chat: &str, reply: &Value, now: i64) {
        let host = self.host.clone();
        let refused_until = self.refused_until;
        let Some(night) = self.active() else { return };
        // The next message from the queue is already being answered.
        if host.chats().get(chat).is_none_or(|c| c.running) {
            return;
        }
        let (Some(state), Some(track)) = (night.state.chats.get_mut(chat), night.tracks.get_mut(chat)) else {
            return;
        };
        let stopped = reply["summary"]["stopped"] == true;
        let error = reply["error"].as_str();
        if error.is_none() && says_finished(reply) {
            *state = ChatState::Finished;
        } else if night.state.phase == Phase::WrappingUp {
            *state = if error.is_some() { ChatState::Failed } else { ChatState::Stopped };
        } else if stopped {
            *state = ChatState::Stopped;
        } else if let Some(error) = error {
            if let Some(reset) = limit_reset(error, refused_until, &night.state.usage, now) {
                *state = ChatState::Paused;
                track.resume_at = Some(reset + MINUTE);
            } else if let Some(delay) = RETRY_AFTER.get(track.failures as usize) {
                track.failures += 1;
                track.resume_at = Some(now + delay);
            } else {
                *state = ChatState::Failed;
            }
        } else {
            track.failures = 0;
            if got_something_done(reply) {
                track.nudges = 0;
            }
            *state = if track.nudges == MAX_NUDGES {
                ChatState::Finished
            } else {
                track.nudges += 1;
                say(&*host, chat, NUDGE)
            };
        }
    }

    fn at_limit(&mut self, now: i64) -> bool {
        let blind = self.blind_since.is_some_and(|since| now - since >= BLIND_LIMIT);
        let charged = self.charged_extra;
        let Some(night) = self.active() else { return false };
        let limit = night.state.plan.usage_limit.as_ref();
        let reached = |l: &UsageLimit| night.state.usage.iter().any(|w| w.id == l.window && w.percent >= l.percent);
        charged || limit.is_some_and(|l| blind || reached(l))
    }

    fn check(&mut self, now: i64) {
        let host = self.host.clone();
        let (at_limit, unsure) = (self.at_limit(now), self.unsure);
        let Some(night) = self.active() else { return };
        let chats = host.chats();
        night.state.plan.chats.retain(|id| chats.contains_key(id));
        night.state.chats.retain(|id, _| chats.contains_key(id));
        night.tracks.retain(|id, _| chats.contains_key(id));

        if night.state.phase == Phase::Running {
            if night.state.plan.stop_at.is_some_and(|at| at <= now) {
                self.wrap_up(Reason::Time, now);
            } else if at_limit {
                self.wrap_up(Reason::Usage, now);
            } else if !unsure {
                for (id, track) in &mut night.tracks {
                    if track.resume_at.is_some_and(|at| at <= now) && !chats[id].running {
                        track.resume_at = None;
                        let good_night = || good_night(&night.state.plan, &night.state.usage, now);
                        let text = if track.told { CARRY_ON.into() } else { good_night() };
                        track.told = true;
                        night.state.chats.insert(id.clone(), say(&*host, id, &text));
                    }
                }
                let settled = |s: &ChatState| matches!(s, ChatState::Finished | ChatState::Stopped | ChatState::Failed);
                if night.state.chats.values().all(settled) {
                    self.finish(Reason::Finished, now);
                }
            }
        }
        let Some(night) = self.active() else { return };
        if let (Some(ends), Some(reason)) = (night.wrap_up_ends, night.state.reason)
            && (now >= ends || !night.state.chats.values().any(|s| *s == ChatState::Working)) {
                self.finish(reason, now);
            }
    }

    fn wrap_up(&mut self, reason: Reason, now: i64) {
        let host = self.host.clone();
        let Some(night) = self.active() else { return };
        night.state.phase = Phase::WrappingUp;
        night.state.reason = Some(reason);
        night.wrap_up_ends = Some(now + WRAP_UP);
        let text = wrap_up_text(&night.state);
        let chats = host.chats();
        for (id, state) in night.state.chats.iter_mut().filter(|(_, s)| **s == ChatState::Working) {
            if chats[id].running {
                host.note(id, &text);
            } else {
                let failing = night.tracks.get(id).is_some_and(|t| t.failures > 0);
                *state = if failing { ChatState::Failed } else { ChatState::Stopped };
            }
        }
    }

    fn finish(&mut self, reason: Reason, now: i64) {
        let host = self.host.clone();
        let Some(night) = self.active() else { return };
        let chats = host.chats();
        for (id, state) in &mut night.state.chats {
            let running = chats.get(id).is_some_and(|c| c.running);
            // An open question costs nothing and can still be answered in the morning.
            let only_waits = *state == ChatState::Waiting && !helpers_at_work(&host.messages(id));
            if running && !only_waits {
                host.stop(id);
            }
            if *state == ChatState::Working {
                *state = ChatState::Stopped;
            }
        }
        night.tracks.values_mut().for_each(|t| t.resume_at = None);
        night.state.phase = Phase::Over;
        night.state.ended_at = Some(now);
        night.state.reason = Some(reason);
    }
}

fn say(host: &dyn Host, chat: &str, text: &str) -> ChatState {
    match host.say(chat, text) {
        Ok(()) => ChatState::Working,
        Err(_) => ChatState::Failed,
    }
}

/// When a used-up plan limit frees up again, if that is why the reply failed.
fn limit_reset(error: &str, refused_until: Option<i64>, usage: &[UsageWindow], now: i64) -> Option<i64> {
    let full = usage.iter().filter(|w| w.percent >= 100.0 && error.to_lowercase().contains("limit"));
    let resets = full.filter_map(|w| w.resets_at).max();
    refused_until.max(resets).filter(|at| *at > now)
}

fn says_finished(reply: &Value) -> bool {
    let last = own_parts(reply).filter(|p| p["type"] == "text").last();
    let text = last.and_then(|p| p["text"].as_str()).unwrap_or_default();
    text.lines().any(|line| line.trim_matches(|c: char| !c.is_alphabetic()) == FINISHED)
}

/// A turn in which every tool failed or was turned down got nowhere.
fn got_something_done(reply: &Value) -> bool {
    own_parts(reply).any(|p| p["type"] == "tool" && p["output"].is_string() && p["isError"] != true)
}

fn helpers_at_work(messages: &[Value]) -> bool {
    let parts = messages.last().into_iter().flat_map(own_parts);
    parts.filter_map(|p| p.get("helper")).any(|h| h.is_object() && h["endedAt"].is_null())
}

fn window_name(id: &str) -> &str {
    if id == "seven_day" { "weekly" } else { "5-hour" }
}

fn good_night(plan: &Plan, usage: &[UsageWindow], now: i64) -> String {
    let time = plan.stop_at.map(|at| {
        let minutes = (at - now) / MINUTE;
        format!("at {}, {} h {} min from now", clock(at), minutes / 60, minutes % 60)
    });
    let limit = plan.usage_limit.as_ref().map(|l| {
        let used = usage.iter().find(|w| w.id == l.window).map_or(0.0, |w| w.percent);
        let window = window_name(&l.window);
        format!("when my {window} Claude usage reaches {}% (it is {}% now)", l.percent, used.round())
    });
    let both = if time.is_some() && limit.is_some() { ", whichever comes first" } else { "" };
    let limits = [time, limit].into_iter().flatten().collect::<Vec<_>>().join(", or ");
    let approvals = match plan.when_asked {
        WhenAsked::Skip => {
            "Requests for permission are turned down automatically while I sleep. When that happens, find another way \
             that needs no permission, or leave that part, note it and carry on."
        }
        WhenAsked::Wait => {
            "A request for permission stays open until I wake up and holds this chat up until then, so leave anything \
             that needs one until last."
        }
    };
    let note = match plan.note.trim() {
        "" => String::new(),
        note => format!("\n\nFrom me for tonight:\n{note}"),
    };
    format!(
        "{OPENING}, so nobody is here to answer you. Please carry on with this chat's work on your own.\n\n\
         - Work through everything that is left without waiting for answers. Where you would normally ask, take the \
         sensible option and note it.\n\
         - Everything stops {limits}{both}. The app enforces this: it tells you when it is time to wrap up and stops \
         you five minutes later, so you do not need to watch the clock or the usage.\n\
         - {approvals}\n\
         - Keep a short list of anything that needs a decision from me, and carry on with the rest.\n\
         - Do not start anything that is hard to undo, such as deleting what cannot be recovered, publishing, sending \
         messages or spending money.\n\
         - Leave things tidy and working. Check your work as you go, and finish one thing before starting the next.\
         {note}\n\n\
         When nothing useful is left, do not invent more. Say what you did, what you checked and what needs me, then \
         end with a line containing only:\n{FINISHED}\n\n\
         This holds until I write that I am up, or write to you without saying that I am asleep."
    )
}

fn wrap_up_text(state: &State) -> String {
    let limit = state.plan.usage_limit.as_ref();
    let why = match (state.reason, limit) {
        (Some(Reason::Usage), Some(l)) => format!("My {} usage is at its limit for tonight", window_name(&l.window)),
        (Some(Reason::Usage), None) => "My plan's usage has run out".into(),
        _ => "It is the time I set for stopping".into(),
    };
    format!(
        "{why}, so wrap up now. I'm still asleep. Within five minutes: finish the step you are on, start nothing new, \
         leave everything in a working state, and write down what is left and what needs me. The app stops you after that."
    )
}

// 1601 to 1970, in milliseconds.
const FILETIME_START: i64 = 11_644_473_600_000;

/// The local time of day, such as 07:30.
fn clock(ms: i64) -> String {
    let ticks = ((ms + FILETIME_START) * 10_000) as u64;
    let file = FILETIME { dwLowDateTime: ticks as u32, dwHighDateTime: (ticks >> 32) as u32 };
    let (mut utc, mut local) = (SYSTEMTIME::default(), SYSTEMTIME::default());
    unsafe {
        FileTimeToSystemTime(&file, &mut utc);
        SystemTimeToTzSpecificLocalTime(ptr::null(), &utc, &mut local);
    }
    format!("{:02}:{:02}", local.wHour, local.wMinute)
}

/// Reads an ISO time in UTC, which is all the usage service sends.
fn parse_time(iso: &str) -> Option<i64> {
    if !iso.ends_with('Z') && !iso.ends_with("+00:00") {
        return None;
    }
    let numbers: Vec<u16> = iso.split(|c: char| !c.is_ascii_digit()).map_while(|n| n.parse().ok()).take(6).collect();
    let [year, month, day, hour, minute, second] = numbers[..] else { return None };
    let time = SYSTEMTIME {
        wYear: year,
        wMonth: month,
        wDay: day,
        wHour: hour,
        wMinute: minute,
        wSecond: second,
        ..Default::default()
    };
    let mut file = FILETIME::default();
    let valid = unsafe { SystemTimeToFileTime(&time, &mut file) } != 0;
    let ticks = ((file.dwHighDateTime as u64) << 32 | file.dwLowDateTime as u64) as i64;
    valid.then_some(ticks / 10_000 - FILETIME_START)
}

/// What a chat reports about the usage along with an answer.
fn reported_windows(info: &Value) -> Vec<UsageWindow> {
    let window = |id: &str| {
        let window = &info["unifiedWindows"][id];
        // Tenths of a percent, because 0.57 * 100 is a little under 57.
        let percent = (window["utilization"].as_f64()? * 1000.0).round() / 10.0;
        Some(UsageWindow { id: id.into(), percent, resets_at: window["resetsAt"].as_i64().map(|s| s * SECOND) })
    };
    ["five_hour", "seven_day"].into_iter().filter_map(window).collect()
}

fn put(usage: &mut Vec<UsageWindow>, window: UsageWindow) {
    usage.retain(|w| w.id != window.id);
    usage.push(window);
}

fn usage_windows(answer: &Value) -> Vec<UsageWindow> {
    let window = |id: &str| {
        let window = &answer["rate_limits"][id];
        let percent = window["utilization_precise"].as_f64().or(window["utilization"].as_f64())?;
        let resets_at = window["resets_at"].as_str().and_then(parse_time);
        Some(UsageWindow { id: id.into(), percent, resets_at })
    };
    ["five_hour", "seven_day"].into_iter().filter_map(window).collect()
}

/// Asks the CLI how much of the plan is used. This uses none of it.
async fn read_usage(mut command: Command) -> Result<Vec<UsageWindow>, String> {
    let failed = |e: std::io::Error| format!("Could not ask Claude for your usage: {e}");
    let mut child = command
        .args(["-p", "--verbose", "--input-format", "stream-json", "--output-format", "stream-json"])
        .args(["--no-session-persistence", "--strict-mcp-config", "--settings", r#"{"disableAllHooks":true}"#])
        .spawn()
        .map_err(failed)?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let mut lines = BufReader::new(child.stdout.take().expect("stdout is piped")).lines();
    let ask = |id: &str, request: Value| {
        format!("{}\n", json!({ "type": "control_request", "request_id": id, "request": request }))
    };
    let requests = ask("start", json!({ "subtype": "initialize" }))
        + &ask("usage", json!({ "subtype": "get_usage", "skip_behaviors": true }));
    let answer = async {
        stdin.write_all(requests.as_bytes()).await.map_err(failed)?;
        while let Some(line) = lines.next_line().await.map_err(failed)? {
            let message: Value = serde_json::from_str(&line).unwrap_or_default();
            if message["type"] == "control_response" && message["response"]["request_id"] == "usage" {
                return Ok(usage_windows(&message["response"]["response"]));
            }
        }
        Err("Claude did not say how much you have used.".into())
    };
    timeout(Duration::from_secs(25), answer).await.unwrap_or(Err("Claude took too long to say how much you have used.".into()))
}

/// Keeps the PC from sleeping, but not its screen, until it is dropped.
struct KeepAwake(#[allow(dead_code)] mpsc::Sender<()>);

impl KeepAwake {
    fn new() -> Self {
        let (held, released) = mpsc::channel::<()>();
        // Windows ties this to the thread that asked for it.
        thread::spawn(move || {
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
            let _ = released.recv();
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        });
        Self(held)
    }
}

impl Host for Arc<Hub> {
    fn chats(&self) -> BTreeMap<String, ChatInfo> {
        let chats = (**self).chats().unwrap_or_default().into_iter();
        chats.map(|(meta, running)| (meta.id, ChatInfo { title: meta.title, pace: meta.pace, running })).collect()
    }

    fn messages(&self, chat: &str) -> Vec<Value> {
        self.conversation(chat).map(|c| c.chat.messages).unwrap_or_default()
    }

    fn say(&self, chat: &str, text: &str) -> Result<(), String> {
        self.send(chat.into(), Draft { text: text.into(), ..Default::default() }, None, Client::Host)
    }

    fn note(&self, chat: &str, text: &str) {
        (**self).note(chat, text);
    }

    fn stop(&self, chat: &str) {
        (**self).stop(chat);
    }

    fn decline(&self, chat: &str, request: &str, message: &str) {
        self.answer(chat, request.into(), Decision::Deny, Some(message.into()), BTreeMap::new());
    }

    fn set_pace(&self, chat: &str, pace: &str) {
        let _ = (**self).set_pace(chat, pace);
    }

    fn show(&self, state: Option<&State>) {
        self.show_overnight(state.map(|s| json!(s)));
    }
}

fn events_in(event: ServerEvent) -> Vec<Event> {
    match event {
        ServerEvent::TurnStarted { meta, user, .. } => {
            let prompt = user.and_then(|u| u["parts"][0]["text"].as_str().map(String::from));
            vec![Event::Started { chat: meta.id, prompt }]
        }
        ServerEvent::TurnEnded { meta, reply } => vec![Event::Ended { chat: meta.id, reply }],
        ServerEvent::TurnEvents { id, events, .. } => {
            let answers = |e: &ProviderEvent| {
                matches!(e, ProviderEvent::TextDelta { .. } | ProviderEvent::ThinkingDelta { .. } | ProviderEvent::ToolCall { .. })
            };
            let answering = events.iter().any(answers).then_some(Event::Answering);
            let useful = events.into_iter().filter_map(|event| match event {
                ProviderEvent::PermissionRequest { id: request, .. } => Some(Event::Asked { chat: id.clone(), request }),
                ProviderEvent::PermissionClosed { id: request } => Some(Event::Answered { chat: id.clone(), request }),
                ProviderEvent::Raw { line, .. } if line.contains("rate_limit_event") => {
                    let message: Value = serde_json::from_str(&line).ok()?;
                    (message["type"] == "rate_limit_event").then(|| Event::RateLimit(message["rate_limit_info"].clone()))
                }
                _ => None,
            });
            useful.chain(answering).collect()
        }
        _ => vec![],
    }
}

/// The usage as last heard, from Claude itself or from a chat.
#[derive(Default)]
struct Usage {
    windows: Vec<UsageWindow>,
    heard_at: i64,
    asked_at: i64,
}

/// Overnight mode as the app uses it: the engine, driven by the clock and the hub.
pub struct Overnight {
    hub: Arc<Hub>,
    engine: Mutex<Engine>,
    /// By account.
    usage: Mutex<HashMap<String, Usage>>,
    /// Held while Claude is being asked, so that everyone who wants to know shares one question.
    asking: tokio::sync::Mutex<()>,
    reports: Reports,
    pub allowance: Arc<Allowance>,
    /// An empty folder, so that questions to Claude pick up no project's instructions.
    folder: PathBuf,
}

impl Overnight {
    pub fn open(hub: Arc<Hub>, data: &Path) -> Result<Arc<Self>, String> {
        let folder = data.join("overnight");
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let engine = Mutex::new(Engine::load(Arc::new(hub.clone()), data.join("overnight.json"), now_ms()));
        Ok(Arc::new(Self { hub, engine, usage: Mutex::default(), asking: Default::default(), reports: Reports::load(data.join("reports.json")), allowance: Allowance::open(data.join("allowance.json")), folder }))
    }

    /// Runs for as long as the app does.
    pub async fn run(self: Arc<Self>) {
        let mut events = self.hub.listen();
        let mut clock = interval(CHECK_EVERY);
        clock.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut awake = None;
        loop {
            select! {
                Some(event) = events.recv() => {
                    let chat = if let ServerEvent::TurnEvents { id, .. } = &event { Some(id.clone()) } else { None };
                    for event in events_in(event) {
                        if let Event::RateLimit(info) = &event {
                            let account = chat.as_deref().map(|chat| self.hub.account_of(chat)).unwrap_or_default();
                            self.heard(&account, reported_windows(info));
                            // shortcut: a night keeps to the limit of one account, count each if chats of several work at night
                            if account != self.hub.account() {
                                continue;
                            }
                        }
                        self.engine.lock().unwrap().handle(event, now_ms());
                    }
                },
                _ = clock.tick() => {
                    let (read, on) = {
                        let mut engine = self.engine.lock().unwrap();
                        (engine.tick(now_ms()), engine.is_on())
                    };
                    if on != awake.is_some() {
                        awake = on.then(KeepAwake::new);
                    }
                    if read {
                        let this = self.clone();
                        tokio::spawn(async move {
                            let account = this.hub.account();
                            let _ = this.ask(&account).await;
                            let reading = this.known(&account, ASK_AGAIN);
                            this.engine.lock().unwrap().usage_read(reading, now_ms());
                        });
                    }
                }
            }
        }
    }

    fn command(&self, account: &str) -> Result<Command, String> {
        let mut command = claude_cli::command(&claude_cli::find_claude(&self.hub.store.settings()?).ok_or(claude_cli::NOT_FOUND)?);
        command.current_dir(&self.folder);
        accounts::use_sign_in(&mut command, accounts::folder(account).as_deref());
        Ok(command)
    }

    fn heard(&self, account: &str, windows: Vec<UsageWindow>) {
        if windows.is_empty() {
            return;
        }
        let now = {
            let mut all = self.usage.lock().unwrap();
            let usage = all.entry(account.into()).or_default();
            usage.heard_at = now_ms();
            windows.into_iter().for_each(|window| put(&mut usage.windows, window));
            usage.windows.sort_by(|a, b| a.id.cmp(&b.id));
            usage.windows.clone()
        };
        self.allowance.learn(account, &now, claude_past::transcript_folders());
        self.hub.show_usage(account, now);
    }

    fn known(&self, account: &str, max_age: i64) -> Option<Vec<UsageWindow>> {
        let all = self.usage.lock().unwrap();
        let usage = all.get(account)?;
        (!usage.windows.is_empty() && now_ms() - usage.heard_at <= max_age).then(|| usage.windows.clone())
    }

    async fn ask(&self, account: &str) -> Result<(), String> {
        let _asking = self.asking.lock().await;
        {
            let mut all = self.usage.lock().unwrap();
            let usage = all.entry(account.into()).or_default();
            if now_ms() - usage.asked_at < ASK_AGAIN {
                return Ok(());
            }
            usage.asked_at = now_ms();
        }
        self.heard(account, read_usage(self.command(account)?).await?);
        Ok(())
    }

    /// For one account, or for the one that is in use.
    pub async fn usage(&self, account: Option<String>) -> Result<Vec<UsageWindow>, String> {
        let account = account.unwrap_or_else(|| self.hub.account());
        let asked = self.ask(&account).await;
        self.known(&account, 60 * MINUTE).ok_or(asked.err().unwrap_or(NO_USAGE.into()))
    }

    pub async fn start(&self, plan: Plan) -> Result<(), String> {
        let usage = self.usage(None).await.ok();
        self.engine.lock().unwrap().start(plan, usage, now_ms())
    }

    pub fn end(self: &Arc<Self>, wants_report: bool) {
        let night = self.engine.lock().unwrap().end(now_ms());
        if let Some(night) = night.filter(|_| wants_report) {
            tokio::spawn(self.clone().report(night));
        }
    }

    pub fn reports(&self) -> Vec<Report> {
        self.reports.all()
    }

    async fn report(self: Arc<Self>, Night { state, tracks, .. }: Night) {
        let info = Host::chats(&self.hub);
        let ids = state.plan.chats.iter();
        let (chats, material) = ids
            .filter_map(|id| {
                let messages = self.hub.messages(id);
                let night = messages.get(tracks.get(id)?.from..).unwrap_or_default();
                Some(ReportChat::new(id, &info.get(id)?.title, *state.chats.get(id)?, night))
            })
            .unzip();
        let report = Report {
            id: state.started_at.to_string(),
            started_at: state.started_at,
            ended_at: state.ended_at.unwrap_or_else(now_ms),
            reason: state.reason.unwrap_or(Reason::Owner),
            usage_at_start: state.usage_at_start,
            usage_at_end: state.usage,
            chats,
        };
        let show = |report: &Report| {
            self.reports.keep(report);
            self.hub.broadcast(ServerEvent::Report { report: json!(report) });
        };
        let summarize = |material| {
            let command = self.command(&self.hub.account());
            async move { report::summarize(command?, material).await }
        };
        report::fill(report, material, summarize, show).await;
    }
}

#[cfg(test)]
mod tests {
    use std::{env, mem};

    use super::*;
    use crate::hub::tests::{hub, options};

    const HOUR: i64 = 60 * MINUTE;
    const NIGHT: i64 = 1_800_000_000_000;

    #[derive(Default)]
    struct World {
        running: BTreeSet<String>,
        queued: BTreeMap<String, String>,
        paces: BTreeMap<String, String>,
        /// What the app did, in order: "say a: text", "stop a" and so on.
        log: Vec<String>,
        helper_at_work: bool,
        shown: Value,
    }

    #[derive(Default)]
    struct Fake(Mutex<World>);

    impl Fake {
        fn did(&self) -> Vec<String> {
            mem::take(&mut self.0.lock().unwrap().log)
        }
    }

    impl Host for Fake {
        fn chats(&self) -> BTreeMap<String, ChatInfo> {
            let world = self.0.lock().unwrap();
            let info = |(id, pace): (&String, &String)| {
                let running = world.running.contains(id);
                (id.clone(), ChatInfo { title: id.to_uppercase(), pace: pace.clone(), running })
            };
            world.paces.iter().map(info).collect()
        }

        fn messages(&self, _: &str) -> Vec<Value> {
            let ended = if self.0.lock().unwrap().helper_at_work { Value::Null } else { json!(5) };
            let tool = json!({ "type": "tool", "parentId": null, "helper": { "endedAt": ended } });
            vec![json!({}), json!({ "parts": [tool] })]
        }

        fn say(&self, chat: &str, text: &str) -> Result<(), String> {
            let world = &mut *self.0.lock().unwrap();
            world.log.push(format!("say {chat}: {text}"));
            if !world.running.insert(chat.into()) {
                world.queued.insert(chat.into(), text.into());
            }
            Ok(())
        }

        fn note(&self, chat: &str, text: &str) {
            self.0.lock().unwrap().log.push(format!("note {chat}: {text}"));
        }

        fn stop(&self, chat: &str) {
            self.0.lock().unwrap().log.push(format!("stop {chat}"));
        }

        fn decline(&self, chat: &str, request: &str, message: &str) {
            self.0.lock().unwrap().log.push(format!("decline {chat} {request}: {message}"));
        }

        fn set_pace(&self, chat: &str, pace: &str) {
            let world = &mut *self.0.lock().unwrap();
            world.log.push(format!("pace {chat} {pace}"));
            world.paces.insert(chat.into(), pace.into());
        }

        fn show(&self, state: Option<&State>) {
            self.0.lock().unwrap().shown = json!(state);
        }
    }

    struct Test {
        host: Arc<Fake>,
        engine: Engine,
        file: PathBuf,
        now: i64,
    }

    impl Drop for Test {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.file);
        }
    }

    fn weekly(percent: f64) -> Vec<UsageWindow> {
        vec![UsageWindow { id: "seven_day".into(), percent, resets_at: Some(NIGHT + 50 * HOUR) }]
    }

    fn plan(change: Value) -> Plan {
        let mut plan = json!({
            "chats": ["a", "b"], "usageLimit": { "window": "seven_day", "percent": 60 }, "stopAt": NIGHT + 8 * HOUR,
            "note": "", "whenAsked": "skip", "pace": "quiet"
        });
        let changes = change.as_object().unwrap().clone();
        plan.as_object_mut().unwrap().extend(changes);
        serde_json::from_value(plan).unwrap()
    }

    impl Test {
        /// Three chats, of which `a` is in the middle of a reply.
        fn new() -> Self {
            let host = Arc::new(Fake::default());
            {
                let world = &mut *host.0.lock().unwrap();
                world.paces = [("a", "blitz"), ("b", "balanced"), ("c", "blitz")].map(|(c, p)| (c.into(), p.into())).into();
                world.running.insert("a".into());
            }
            let file = env::temp_dir().join(format!("overnight-{:?}.json", thread::current().id()));
            let _ = fs::remove_file(&file);
            let engine = Engine::load(host.clone(), file.clone(), NIGHT);
            Self { host, engine, file, now: NIGHT }
        }

        fn asleep(change: Value) -> Self {
            let mut test = Self::new();
            test.engine.start(plan(change), Some(weekly(22.0)), NIGHT).unwrap();
            test.host.did();
            test
        }

        /// A reply ends, and the queued message, if any, starts the next.
        fn end(&mut self, chat: &str, reply: Value) -> Vec<String> {
            let next = {
                let world = &mut *self.host.0.lock().unwrap();
                world.running.remove(chat);
                let next = world.queued.remove(chat);
                next.inspect(|_| _ = world.running.insert(chat.into()))
            };
            self.engine.handle(Event::Ended { chat: chat.into(), reply }, self.now);
            if next.is_some() {
                self.engine.handle(Event::Started { chat: chat.into(), prompt: next }, self.now);
            }
            self.host.did()
        }

        fn ask(&mut self, chat: &str) -> Vec<String> {
            self.engine.handle(Event::Asked { chat: chat.into(), request: "r".into() }, self.now);
            self.host.did()
        }

        fn wait(&mut self, time: i64) -> Vec<String> {
            self.now += time;
            self.engine.tick(self.now);
            self.host.did()
        }

        fn usage(&mut self, reading: Option<Vec<UsageWindow>>) -> Vec<String> {
            self.engine.usage_read(reading, self.now);
            self.host.did()
        }

        fn restart(&mut self) {
            self.host.0.lock().unwrap().running.clear();
            self.host.0.lock().unwrap().queued.clear();
            self.engine = Engine::load(self.host.clone(), self.file.clone(), self.now);
        }

        fn shown(&self, key: &str) -> Value {
            self.host.0.lock().unwrap().shown[key].clone()
        }

        fn chat(&self, id: &str) -> Value {
            self.shown("chats")[id].clone()
        }
    }

    fn said(text: &str) -> Value {
        json!({ "parts": [{ "type": "text", "text": text }], "summary": { "stopped": false } })
    }

    fn worked() -> Value {
        json!({ "parts": [{ "type": "tool", "parentId": null, "output": "ok", "isError": false }], "summary": { "stopped": false } })
    }

    fn failed(error: &str) -> Value {
        json!({ "parts": [], "error": error })
    }

    fn done() -> Value {
        said("All of it works.\n\n**OVERNIGHT FINISHED**")
    }

    #[test]
    fn starting_tells_every_chat_the_limits() {
        let mut test = Test::new();
        let change = json!({ "note": " Leave the shop alone. " });
        test.engine.start(plan(change), Some(weekly(22.4)), NIGHT).unwrap();
        let did = test.host.did();
        assert_eq!((did[0].as_str(), did[2].as_str(), did.len()), ("pace a quiet", "pace b quiet", 4));
        let time = clock(NIGHT + 8 * HOUR);
        for (line, chat) in [(&did[1], "a"), (&did[3], "b")] {
            assert!(line.starts_with(&format!("say {chat}: I'm going to bed")), "{line}");
            assert!(line.contains(&format!("stops at {time}, 8 h 0 min from now, or when my weekly Claude usage reaches 60% (it is 22% now), whichever")));
            assert!(line.contains("turned down automatically") && line.contains("tonight:\nLeave the shop alone.\n\nWhen"));
            assert!(line.contains(&format!("containing only:\n{FINISHED}\n")));
        }
        assert_eq!((test.chat("a"), test.chat("b"), test.chat("c")), (json!("working"), json!("working"), Value::Null));
        // `a` was mid-reply, so the message waits in its queue and is not followed by a nudge.
        assert!(test.end("a", worked()).is_empty());
        assert_eq!(test.engine.start(plan(json!({})), None, NIGHT).unwrap_err(), "Overnight mode is already on.");
    }

    #[test]
    fn a_plan_needs_a_limit_that_can_be_kept() {
        let mut test = Test::new();
        for (change, usage, problem) in [
            (json!({ "usageLimit": null, "stopAt": null }), Some(weekly(22.0)), "Set a stop time"),
            (json!({ "stopAt": NIGHT }), Some(weekly(22.0)), "already passed"),
            (json!({}), Some(weekly(60.0)), "already used 60%"),
            (json!({ "usageLimit": { "window": "seven_day", "percent": 150 } }), Some(weekly(22.0)), "already used 22%"),
            (json!({ "usageLimit": { "window": "five_hour", "percent": 60 } }), Some(weekly(22.0)), "could not be read"),
            (json!({}), None, "could not be read"),
            (json!({ "chats": [] }), Some(weekly(22.0)), "at least one chat"),
            (json!({ "chats": ["gone"] }), Some(weekly(22.0)), "no longer exists"),
        ] {
            let error = test.engine.start(plan(change), usage, NIGHT).unwrap_err();
            assert!(error.contains(problem), "{error}");
        }
        assert!(test.host.did().is_empty() && !test.engine.is_on());
        // Only the time matters here, so not knowing the usage is no reason to refuse.
        test.engine.start(plan(json!({ "usageLimit": null })), None, NIGHT).unwrap();
        test.wait(HOUR);
        assert_eq!(test.shown("phase"), "running");
    }

    #[test]
    fn nudges_until_nothing_more_happens() {
        let mut test = Test::asleep(json!({}));
        let nudge = vec![format!("say b: {NUDGE}")];
        assert_eq!(test.end("b", said("Shall I go on?")), nudge);
        assert_eq!(test.end("b", said("Hm.")), nudge);
        // Getting something done starts the count again; being turned down does not.
        assert_eq!(test.end("b", worked()), nudge);
        let mut refused = worked();
        refused["parts"][0]["isError"] = json!(true);
        assert_eq!(test.end("b", refused), nudge);
        assert_eq!(test.end("b", said("Nothing left.")), nudge);
        assert_eq!(test.chat("b"), "working");
        assert!(test.end("b", said("Still nothing.")).is_empty());
        assert_eq!(test.chat("b"), "finished");
    }

    #[test]
    fn ends_when_every_chat_has_finished() {
        let mut test = Test::asleep(json!({}));
        assert!(!says_finished(&said("I will write OVERNIGHT FINISHED when I am done.")));
        assert!(test.end("b", done()).is_empty());
        assert_eq!((test.chat("b"), test.shown("phase")), (json!("finished"), json!("running")));
        // The owner writes from their phone after all.
        test.host.0.lock().unwrap().running.insert("b".into());
        test.engine.handle(Event::Started { chat: "b".into(), prompt: Some("One more thing".into()) }, test.now);
        assert_eq!(test.chat("b"), "working");
        test.end("b", done());
        test.end("a", worked());
        test.end("a", done());
        assert_eq!((test.shown("phase"), test.shown("reason")), (json!("over"), json!("finished")));
        // Something left running in the background wakes a chat, with nobody watching the limits.
        test.engine.handle(Event::Started { chat: "a".into(), prompt: None }, test.now);
        assert_eq!(test.host.did(), ["stop a"]);
    }

    #[test]
    fn stopping_a_chat_by_hand_keeps_it_stopped() {
        let mut test = Test::asleep(json!({}));
        assert!(test.end("b", json!({ "parts": [], "summary": { "stopped": true } })).is_empty());
        assert!(test.wait(HOUR).is_empty());
        assert_eq!(test.chat("b"), "stopped");
    }

    #[test]
    fn requests_are_turned_down_or_left_open_but_never_approved() {
        let mut test = Test::new();
        // This one was open before going to bed.
        test.ask("a");
        test.engine.start(plan(json!({})), Some(weekly(22.0)), NIGHT).unwrap();
        assert_eq!(test.host.did().last().unwrap(), &format!("decline a r: {ASLEEP}"));
        assert_eq!(test.ask("b"), [format!("decline b r: {ASLEEP}")]);
        assert_eq!(test.chat("b"), "working");
        assert!(test.ask("c").is_empty());

        let mut test = Test::asleep(json!({ "whenAsked": "wait" }));
        assert!(test.ask("a").is_empty() && test.ask("b").is_empty());
        assert_eq!(test.chat("b"), "waiting");
        test.engine.handle(Event::Answered { chat: "b".into(), request: "r".into() }, test.now);
        assert_eq!(test.chat("b"), "working");
        // An open question survives the end of the night, unless helpers are still at work behind it.
        test.end("b", done());
        assert!(test.wait(8 * HOUR).is_empty());
        assert_eq!((test.shown("phase"), test.chat("a")), (json!("over"), json!("waiting")));

        let mut test = Test::asleep(json!({ "whenAsked": "wait" }));
        test.ask("a");
        test.end("b", done());
        test.host.0.lock().unwrap().helper_at_work = true;
        assert_eq!(test.wait(8 * HOUR), ["stop a"]);
    }

    #[test]
    fn at_the_stop_time_chats_wrap_up_and_are_then_stopped() {
        let mut test = Test::asleep(json!({}));
        test.end("a", worked());
        assert!(test.wait(8 * HOUR - SECOND).is_empty());
        let did = test.wait(SECOND);
        assert!(did.len() == 2 && did[0].starts_with("note a: It is the time I set for stopping, so wrap up now."), "{did:?}");
        assert_eq!((test.shown("phase"), test.shown("reason")), (json!("wrappingUp"), json!("time")));
        assert!(test.end("a", said("Left it tidy.")).is_empty());
        assert_eq!((test.chat("a"), test.shown("phase")), (json!("stopped"), json!("wrappingUp")));
        assert!(test.wait(5 * MINUTE - SECOND).is_empty());
        assert_eq!(test.wait(SECOND), ["stop b"]);
        assert_eq!((test.chat("b"), test.shown("phase")), (json!("stopped"), json!("over")));
        // Its last words come in after the end and change nothing.
        assert!(test.end("b", worked()).is_empty() && test.wait(HOUR).is_empty());
        assert_eq!(test.shown("endedAt"), NIGHT + 8 * HOUR + WRAP_UP);
    }

    #[test]
    fn at_the_usage_limit_chats_wrap_up() {
        let mut test = Test::asleep(json!({}));
        assert!(test.usage(Some(weekly(56.0))).is_empty());
        test.now += READ_EVERY;
        assert!(test.engine.tick(test.now) && !test.engine.tick(test.now + READ_EVERY_NEAR));
        test.usage(Some(weekly(57.0)));
        assert!(test.engine.tick(test.now + READ_EVERY_NEAR));
        let did = test.usage(Some(weekly(60.0)));
        assert!(did[0].starts_with("note a: My weekly usage is at its limit for tonight, so wrap up now."), "{did:?}");
        assert_eq!(test.shown("reason"), "usage");

        // The same from what running chats report on the way.
        let mut test = Test::asleep(json!({}));
        let info = |used: f64| json!({ "status": "allowed", "unifiedWindows": { "seven_day": { "utilization": used, "resetsAt": 1_800_100_000 } } });
        test.engine.handle(Event::RateLimit(info(0.57)), test.now);
        assert_eq!(test.shown("usage"), json!([{ "id": "seven_day", "percent": 57.0, "resetsAt": 1_800_100_000_000_i64 }]));
        test.engine.handle(Event::RateLimit(info(0.61)), test.now);
        assert_eq!(test.shown("phase"), "wrappingUp");
    }

    #[test]
    fn extra_usage_is_never_spent() {
        let mut test = Test::asleep(json!({ "usageLimit": null }));
        test.engine.handle(Event::RateLimit(json!({ "status": "rejected", "isUsingOverage": true })), test.now);
        assert_eq!(test.shown("phase"), "wrappingUp");
        assert!(test.host.did()[0].contains("My plan's usage has run out"));
    }

    #[test]
    fn not_knowing_the_usage_counts_as_reaching_the_limit() {
        let mut test = Test::asleep(json!({}));
        test.usage(None);
        test.wait(9 * MINUTE);
        // A reading without the weekly window is no better than none.
        test.usage(Some(vec![]));
        assert_eq!(test.shown("phase"), "running");
        test.usage(Some(weekly(30.0)));
        test.wait(MINUTE);
        test.usage(None);
        test.wait(BLIND_LIMIT - SECOND);
        assert_eq!(test.shown("phase"), "running");
        test.wait(SECOND);
        assert_eq!((test.shown("phase"), test.shown("reason")), (json!("wrappingUp"), json!("usage")));

        let mut test = Test::asleep(json!({ "usageLimit": null }));
        test.usage(None);
        test.wait(HOUR);
        assert_eq!(test.shown("phase"), "running");
    }

    #[test]
    fn the_usage_stays_known_while_chats_are_being_answered() {
        let mut test = Test::asleep(json!({}));
        test.usage(Some(weekly(30.0)));
        test.usage(None);
        for _ in 0..8 {
            test.wait(BLIND_LIMIT - SECOND);
            test.engine.handle(Event::Answering, test.now);
            assert!(!test.engine.tick(test.now + READ_EVERY - SECOND), "nothing to ask Claude for");
        }
        assert_eq!(test.shown("phase"), "running");
        test.usage(None);
        test.wait(BLIND_LIMIT);
        assert_eq!(test.shown("phase"), "wrappingUp");
    }

    #[test]
    fn failures_are_retried_twice() {
        let mut test = Test::asleep(json!({}));
        let again = vec![format!("say b: {CARRY_ON}")];
        assert!(test.end("b", failed("Overloaded")).is_empty() && test.wait(MINUTE - SECOND).is_empty());
        assert_eq!(test.wait(SECOND), again);
        assert!(test.end("b", failed("Overloaded")).is_empty() && test.wait(5 * MINUTE - SECOND).is_empty());
        assert_eq!(test.wait(SECOND), again);
        assert!(test.end("b", failed("Overloaded")).is_empty());
        assert_eq!(test.chat("b"), "failed");

        // `a` failed before its queued good-night message was sent, so it gets that and no "carry on".
        test.host.0.lock().unwrap().queued.clear();
        test.end("a", failed("Overloaded"));
        assert!(test.wait(MINUTE)[0].starts_with("say a: I'm going to bed"));
    }

    #[test]
    fn a_used_up_window_pauses_a_chat_until_it_resets() {
        let mut test = Test::asleep(json!({}));
        let mut usage = weekly(30.0);
        let reset = NIGHT + 2 * HOUR;
        usage.push(UsageWindow { id: "five_hour".into(), percent: 100.0, resets_at: Some(reset) });
        test.usage(Some(usage));
        assert!(test.end("b", failed("You've hit your session limit")).is_empty());
        assert_eq!(test.chat("b"), "paused");
        assert!(test.wait(2 * HOUR).is_empty());
        assert_eq!(test.wait(MINUTE), [format!("say b: {CARRY_ON}")]);
        assert_eq!(test.chat("b"), "working");

        // This one frees up only after the stop time, so the chat stays put.
        let resets_at = (NIGHT + 9 * HOUR) / 1000;
        test.engine.handle(Event::RateLimit(json!({ "status": "rejected", "resetsAt": resets_at })), test.now);
        test.end("b", failed("Out of usage"));
        test.end("a", worked());
        test.end("a", done());
        assert!(test.wait(5 * HOUR).is_empty());
        assert_eq!((test.chat("b"), test.shown("phase")), (json!("paused"), json!("running")));
        test.wait(HOUR);
        assert_eq!((test.chat("b"), test.shown("reason")), (json!("paused"), json!("time")));
    }

    #[test]
    fn carries_on_after_a_restart_once_the_usage_is_known() {
        let mut test = Test::asleep(json!({}));
        test.end("b", done());
        test.restart();
        assert!(test.engine.is_on() && test.wait(CHECK_EVERY.as_millis() as i64).is_empty());
        // The good-night message was still waiting in the queue, so it is sent again.
        let did = test.usage(Some(weekly(40.0)));
        assert!(did.len() == 1 && did[0].starts_with("say a: I'm going to bed"), "{did:?}");
        assert_eq!((test.chat("a"), test.chat("b")), (json!("working"), json!("finished")));

        test.restart();
        assert!(test.usage(Some(weekly(60.0))).is_empty());
        assert_eq!((test.shown("phase"), test.chat("a")), (json!("over"), json!("stopped")));
    }

    #[test]
    fn a_restart_after_the_stop_time_ends_the_night() {
        let mut test = Test::asleep(json!({}));
        test.now += 10 * HOUR;
        test.restart();
        assert!(test.host.did().is_empty());
        assert_eq!((test.shown("phase"), test.shown("reason")), (json!("over"), json!("time")));
        assert_eq!(test.shown("endedAt"), NIGHT + 8 * HOUR);
        assert!(test.engine.end(test.now).is_some());
        test.restart();
        assert!(!test.engine.is_on());
    }

    #[test]
    fn getting_up_puts_paces_back_and_stops_nothing() {
        let mut test = Test::asleep(json!({}));
        test.host.set_pace("b", "blitz");
        test.host.did();
        let night = test.engine.end(test.now + HOUR).unwrap();
        // The pace picked for `b` during the night stays.
        assert_eq!(test.host.did(), ["pace a blitz"]);
        assert_eq!((night.state.reason, night.state.ended_at), (Some(Reason::Owner), Some(NIGHT + HOUR)));
        assert_eq!(night.tracks["a"].from, 0);
        assert_eq!(night.tracks["b"].from, 2);
        assert!(test.end("a", worked()).is_empty() && test.engine.end(test.now).is_none());
    }

    #[test]
    fn a_deleted_chat_is_forgotten() {
        let mut test = Test::asleep(json!({}));
        test.host.0.lock().unwrap().paces.remove("a");
        test.wait(SECOND);
        assert_eq!(test.shown("chats"), json!({ "b": "working" }));
        test.end("b", done());
        assert_eq!(test.shown("phase"), "over");
    }

    /// The fake provider repeats what it is told. The good-night message has "ask" in it, so it
    /// asks for permission, and "wait", so it then works until it is stopped.
    #[tokio::test]
    async fn the_real_hub_carries_it_out() {
        let hub = hub();
        let mut events = hub.listen();
        let file = env::temp_dir().join("overnight-hub-test.json");
        let _ = fs::remove_file(&file);
        let mut engine = Engine::load(Arc::new(hub.clone()), file.clone(), NIGHT);
        let hello = Draft { text: "hello".into(), ..Default::default() };
        hub.send("c".into(), hello, Some(options()), Client::Desktop).unwrap();

        let (mut now, mut ended, mut phases) = (NIGHT, 0, vec![]);
        while ended < 2 {
            let event = timeout(Duration::from_secs(5), events.recv()).await.expect("the event should come").unwrap();
            if let ServerEvent::Overnight { state: Some(state) } = &event {
                phases.push(state["phase"].clone());
            }
            let news = events_in(event);
            let answered = news.iter().any(|e| matches!(e, Event::Answered { .. }));
            let over = news.iter().any(|e| matches!(e, Event::Ended { .. }));
            news.into_iter().for_each(|e| engine.handle(e, now));
            if over && ended == 0 {
                engine.start(plan(json!({ "chats": ["c"], "usageLimit": null })), None, now).unwrap();
                assert_eq!(hub.conversation("c").unwrap().chat.meta.pace, "quiet");
            }
            ended += over as u32;
            if answered {
                // Told at the stop time, and stopped five minutes later because it does not listen.
                now += 8 * HOUR;
                engine.tick(now);
                now += WRAP_UP;
                engine.tick(now);
            }
        }
        phases.dedup();
        assert_eq!(phases, ["running", "wrappingUp", "over"]);
        let night = engine.end(now).unwrap();
        assert_eq!((night.state.phase, night.state.reason), (Phase::Over, Some(Reason::Time)));
        assert_eq!((night.state.chats["c"], night.tracks["c"].from), (ChatState::Stopped, 2));
        let chat = hub.conversation("c").unwrap().chat;
        assert_eq!((chat.meta.pace.as_str(), chat.messages.len()), ("balanced", 4));
        let reply = &chat.messages[3];
        assert!(reply["parts"][0]["text"].as_str().unwrap().ends_with(ASLEEP));
        assert_eq!(reply["summary"]["stopped"], true);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn usage_answers_are_read() {
        let answer = json!({ "rate_limits_available": true, "rate_limits": {
            "five_hour": null,
            "seven_day": { "utilization": 22, "utilization_precise": 22.4, "resets_at": "2027-01-15T08:00:00.123456+00:00" }
        } });
        let resets_at = Some(1_800_000_000_000);
        assert_eq!(usage_windows(&answer), [UsageWindow { id: "seven_day".into(), percent: 22.4, resets_at }]);
        assert!(usage_windows(&json!({ "rate_limits_available": false })).is_empty());
        assert_eq!((parse_time("tomorrow"), parse_time("2027-01-15T08:00:00+02:00")), (None, None));
    }
}
