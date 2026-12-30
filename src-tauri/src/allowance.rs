//! What a reply costs as a share of the plan. Claude Code says what it would cost at list prices,
//! but not how much of the plan that is. That follows from what all chats on this PC cost since
//! the limit last started over, set against how much of it is used by now.

use std::{
    collections::HashMap,
    fs::{self, File},
    io::{BufRead, BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

use serde::{Deserialize, Serialize};
use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};

use crate::{accounts::OWN, overnight::UsageWindow, providers::claude_past::milliseconds, util::now_ms};

const HOUR: i64 = 60 * 60 * 1000;
/// The size of a plan hardly changes, and measuring it reads a lot of files.
const MEASURE_AGAIN: i64 = 12 * HOUR;
/// Below this, rounding says more than what was used.
const ENOUGH: f64 = 2.0;
/// Where a search for the first line that counts may stop.
const NEAR: u64 = 1 << 20;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Share {
    pub percent: f64,
    /// The limit it is a part of, as in `UsageWindow`.
    pub window: String,
}

/// What is known about each account's plan, by account.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Known {
    sizes: HashMap<String, Size>,
    /// Replies written as accounts other than Claude Code's own. Transcripts do not say whose they are.
    elsewhere: Vec<Reply>,
    /// For those accounts: how much was used when this app first looked at the limit as it is now.
    first: HashMap<String, UsageWindow>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Reply {
    account: String,
    at: i64,
    cost: f64,
}

/// How much one dollar at list prices takes of a limit, in percent.
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Size {
    window: String,
    per_dollar: f64,
    measured_at: i64,
}

pub struct Allowance {
    file: PathBuf,
    known: Mutex<Known>,
    measuring: AtomicBool,
}

impl Allowance {
    pub fn open(file: PathBuf) -> Arc<Self> {
        let known = fs::read(&file).ok().and_then(|json| serde_json::from_slice(&json).ok()).unwrap_or_default();
        Arc::new(Self { file, known: Mutex::new(known), measuring: AtomicBool::new(false) })
    }

    fn save(&self, known: &Known) {
        let _ = serde_json::to_vec(known).map(|json| fs::write(&self.file, json));
    }

    /// Call once for every reply.
    pub fn share(&self, account: &str, cost: f64) -> Option<Share> {
        let known = &mut *self.known.lock().unwrap();
        if account != OWN {
            let now = now_ms();
            known.elsewhere.retain(|reply| now - reply.at < 8 * 24 * HOUR);
            known.elsewhere.push(Reply { account: account.into(), at: now, cost });
            self.save(known);
        }
        known.sizes.get(account).map(|size| Share { percent: cost * size.per_dollar, window: size.window.clone() })
    }

    /// Learns the size of an account's plan from what was used since this app first saw its limit
    /// as it is now, all of it through this app as far as anyone can tell.
    fn learn_elsewhere(&self, account: &str, window: UsageWindow) {
        let known = &mut *self.known.lock().unwrap();
        let first = known.first.get(account).filter(|first| first.id == window.id && first.resets_at == window.resets_at);
        let Some(first) = first.cloned() else {
            known.first.insert(account.into(), window);
            return self.save(known);
        };
        let since = window.resets_at.map_or(0, |at| at - length(&window.id));
        let replies = known.elsewhere.iter().filter(|reply| reply.account == account && reply.at >= since);
        let (spent, used) = (replies.map(|reply| reply.cost).sum::<f64>(), window.percent - first.percent);
        if spent > 0.0 && used >= ENOUGH {
            let size = Size { per_dollar: used / spent, window: window.id, measured_at: now_ms() };
            known.sizes.insert(account.into(), size);
            self.save(known);
        }
    }

    /// Measures the plan again if it is time to, in the background. `transcripts` are the folders
    /// Claude Code keeps its chats in.
    pub fn learn(self: &Arc<Self>, account: &str, usage: &[UsageWindow], transcripts: Vec<PathBuf>) {
        let window = usage.iter().find(|w| w.id == "seven_day").or(usage.first());
        if account != OWN {
            return window.cloned().into_iter().for_each(|window| self.learn_elsewhere(account, window));
        }
        let size = self.known.lock().unwrap().sizes.get(OWN).cloned();
        let fresh = size.is_some_and(|size| now_ms() - size.measured_at < MEASURE_AGAIN);
        let Some(window) = window.filter(|w| !fresh && w.percent >= ENOUGH).cloned() else { return };
        let Some(started_at) = window.resets_at.map(|at| at - length(&window.id)) else { return };
        if self.measuring.swap(true, Ordering::Relaxed) {
            return;
        }
        let plan = self.clone();
        thread::spawn(move || {
            // Reads whenever nobody else wants the disk.
            unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) };
            let all = spent_since(&transcripts, started_at);
            let known = &mut *plan.known.lock().unwrap();
            let others = known.elsewhere.iter().filter(|reply| reply.at >= started_at).map(|reply| reply.cost);
            let spent = all - others.sum::<f64>();
            if spent > 0.0 {
                let size = Size { per_dollar: window.percent / spent, window: window.id, measured_at: now_ms() };
                known.sizes.insert(OWN.into(), size);
                plan.save(known);
            }
            plan.measuring.store(false, Ordering::Relaxed);
        });
    }
}

fn length(window: &str) -> i64 {
    if window == "five_hour" { 5 * HOUR } else { 7 * 24 * HOUR }
}

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    kind: String,
    timestamp: Option<String>,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    id: Option<String>,
    model: Option<String>,
    usage: Option<Tokens>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
struct Tokens {
    input_tokens: u64,
    output_tokens: u64,
    cache_read_input_tokens: u64,
    cache_creation_input_tokens: u64,
    cache_creation: Option<Written>,
    speed: Option<String>,
}

#[derive(Deserialize, Clone, Default, Debug)]
#[serde(default)]
struct Written {
    ephemeral_1h_input_tokens: u64,
}

/// What every chat in these folders cost since then, in dollars at list prices.
fn spent_since(transcripts: &[PathBuf], since: i64) -> f64 {
    // A message has a line for each of its parts, and a chat that was copied has them all again.
    let mut messages: HashMap<String, f64> = HashMap::new();
    let mut folders = transcripts.to_vec();
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let (path, Ok(about)) = (entry.path(), entry.metadata()) else { continue };
            if about.is_dir() {
                folders.push(path);
            } else if path.extension().is_some_and(|e| e == "jsonl") && changed(&about) >= since {
                let _ = read(&path, since, &mut messages);
            }
        }
    }
    messages.values().sum()
}

fn changed(file: &fs::Metadata) -> i64 {
    let time = file.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
    time.map_or(0, |time| time.as_millis() as i64)
}

fn read(path: &Path, since: i64, messages: &mut HashMap<String, f64>) -> std::io::Result<()> {
    let mut file = BufReader::with_capacity(1 << 20, File::open(path)?);
    let start = first_since(&mut file, since)?;
    file.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    while file.read_until(b'\n', &mut bytes)? > 0 {
        if let Some((id, cost)) = std::str::from_utf8(&bytes).ok().and_then(|line| priced(line, since)) {
            messages.insert(id, cost);
        }
        bytes.clear();
    }
    Ok(())
}

/// Close to where the lines from `since` on begin. Transcripts can be a gigabyte, most of it old.
fn first_since(file: &mut BufReader<File>, since: i64) -> std::io::Result<u64> {
    let (mut low, mut high) = (0, file.get_ref().metadata()?.len());
    let mut bytes = Vec::new();
    while high - low > NEAR {
        let middle = low + (high - low) / 2;
        file.seek(SeekFrom::Start(middle))?;
        // The rest of a line that began earlier.
        bytes.clear();
        let mut at = middle + file.read_until(b'\n', &mut bytes)? as u64;
        let time = loop {
            bytes.clear();
            let read = file.read_until(b'\n', &mut bytes)?;
            at += read as u64;
            let time = std::str::from_utf8(&bytes).ok().and_then(time_of);
            if read == 0 || at >= high || time.is_some() {
                break time;
            }
        };
        match time {
            Some(time) if time < since => low = middle,
            _ => high = middle,
        }
    }
    Ok(low)
}

fn time_of(line: &str) -> Option<i64> {
    let rest = line.split_once(r#""timestamp":""#)?.1;
    milliseconds(rest.split_once('"')?.0)
}

/// The id and the cost of a message Claude wrote since then.
fn priced(line: &str, since: i64) -> Option<(String, f64)> {
    if !line.contains(r#""usage":{"#) || !line.contains(r#""type":"assistant""#) {
        return None;
    }
    let line: Line = serde_json::from_str(line).ok()?;
    let message = line.message.filter(|_| line.kind == "assistant")?;
    if milliseconds(&line.timestamp?)? < since {
        return None;
    }
    Some((message.id?, cost(&message.model?, &message.usage?)))
}

/// Input and output per million tokens, and what reading from the cache takes of the input price.
/// shortcut: a fixed list from platform.claude.com/docs/en/about-claude/pricing, add new models as they come out
const PRICES: [(&str, f64, f64, f64); 16] = [
    ("fable-5-2", 8.0, 40.0, 0.025),
    ("mythos-5-2", 8.0, 40.0, 0.025),
    ("fable-5-1", 10.0, 50.0, 0.025),
    ("mythos-5-1", 10.0, 50.0, 0.025),
    ("fable-5", 10.0, 50.0, 0.1),
    ("mythos-5", 10.0, 50.0, 0.1),
    ("opus-5-5", 4.0, 20.0, 0.05),
    ("opus-5-6", 4.0, 20.0, 0.05),
    ("opus", 5.0, 25.0, 0.1),
    ("sonnet-5-5", 2.0, 10.0, 0.05),
    ("sonnet-5-6", 2.0, 10.0, 0.05),
    ("sonnet-5", 2.0, 10.0, 0.1),
    ("sonnet", 3.0, 15.0, 0.1),
    ("haiku-5", 0.1, 0.5, 0.1),
    ("haiku", 1.0, 5.0, 0.1),
    ("", 4.0, 20.0, 0.05),
];

fn cost(model: &str, tokens: &Tokens) -> f64 {
    if model.starts_with('<') {
        // Written by Claude Code itself.
        return 0.0;
    }
    let (_, input, output, reading) = PRICES.iter().find(|(name, ..)| model.contains(name)).expect("the last one fits all");
    let long = tokens.cache_creation.as_ref().map_or(0, |written| written.ephemeral_1h_input_tokens);
    let short = tokens.cache_creation_input_tokens.saturating_sub(long);
    let prompt = tokens.input_tokens + tokens.cache_read_input_tokens + tokens.cache_creation_input_tokens;
    let sent = tokens.input_tokens as f64
        + tokens.cache_read_input_tokens as f64 * reading
        + short as f64 * 1.25
        + long as f64 * 2.0;
    let mut dollars = (sent * input + tokens.output_tokens as f64 * output) / 1e6;
    if model.contains("haiku-5") && prompt > 100_000 {
        dollars *= 5.0;
    }
    if tokens.speed.as_deref() == Some("fast") {
        dollars *= 2.0;
    }
    dollars
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random;
    use serde_json::json;

    #[test]
    fn tokens_are_priced_as_claude_code_does() {
        // From a result of Claude Code: 0.0087698 dollars for these tokens.
        let tokens = Tokens {
            input_tokens: 8,
            output_tokens: 956,
            cache_read_input_tokens: 158_040,
            cache_creation_input_tokens: 33_553,
            cache_creation: Some(Written { ephemeral_1h_input_tokens: 33_553 }),
            speed: None,
        };
        // It was several requests, each of them short.
        assert!((cost("claude-haiku-5-5", &tokens) / 5.0 - 0.0087698).abs() < 1e-7);
        let output = |model, speed: Option<&str>| {
            cost(model, &Tokens { output_tokens: 1_000_000, speed: speed.map(String::from), ..Default::default() })
        };
        let models = [("claude-opus-5-6", 20.0), ("claude-opus-5", 25.0), ("claude-opus-4-8", 25.0), ("claude-sonnet-5-6", 10.0), ("claude-fable-5", 50.0)];
        for (model, dollars) in models {
            assert_eq!(output(model, None), dollars, "{model}");
        }
        assert_eq!((output("claude-opus-5-6", Some("fast")), output("<synthetic>", None)), (40.0, 0.0));
    }

    #[test]
    fn only_what_was_written_since_counts_and_only_once() {
        let folder = std::env::temp_dir().join(format!("clankergui plan {}", random::<8>()));
        fs::create_dir_all(folder.join("deep")).unwrap();
        let line = |id: &str, day: u32| {
            let usage = json!({ "input_tokens": 0, "output_tokens": 50_000 });
            let message = json!({ "id": id, "model": "claude-opus-5-6", "usage": usage, "content": [{ "text": "x".repeat(2_000) }] });
            json!({ "type": "assistant", "timestamp": format!("2026-12-{day:02}T08:00:00.000Z"), "message": message }).to_string() + "\n"
        };
        // Long enough to look for the start instead of reading it all.
        let old: String = (0..1_500).map(|n| line(&format!("old{n}"), 1 + n / 100)).collect();
        let new = [line("a", 29), line("a", 29), line("b", 30), json!({ "type": "user", "usage": {} }).to_string()].concat();
        fs::write(folder.join("long.jsonl"), old + &new).unwrap();
        fs::write(folder.join("deep").join("copy.jsonl"), line("b", 30) + &line("c", 30) + "broken").unwrap();
        let since = milliseconds("2026-12-29T00:00:00.000Z").unwrap();
        assert!((spent_since(std::slice::from_ref(&folder), since) - 3.0).abs() < 1e-9);
        assert_eq!(spent_since(std::slice::from_ref(&folder), now_ms() + HOUR), 0.0);

        let plan = Allowance::open(folder.join("plan.json"));
        assert_eq!(plan.share(OWN, 1.0), None);
        let usage = |percent| vec![UsageWindow { id: "seven_day".into(), percent, resets_at: Some(since + 7 * 24 * HOUR) }];
        plan.learn(OWN, &usage(1.0), vec![folder.clone()]);
        assert!(!plan.measuring.load(Ordering::Relaxed), "too little to go by");
        plan.learn(OWN, &usage(30.0), vec![folder.clone()]);
        while plan.measuring.load(Ordering::Relaxed) {
            thread::sleep(std::time::Duration::from_millis(10));
        }
        let share = plan.share(OWN, 0.5).unwrap();
        assert!((share.percent - 5.0).abs() < 1e-9 && share.window == "seven_day");
        assert_eq!(Allowance::open(folder.join("plan.json")).share(OWN, 0.5), Some(share), "it is remembered");

        // Another account is measured by what it did here.
        let soon = |percent| vec![UsageWindow { id: "seven_day".into(), percent, resets_at: Some(now_ms() / HOUR * HOUR + 24 * HOUR) }];
        plan.learn("work", &soon(10.0), vec![]);
        assert_eq!(plan.share("work", 4.0), None);
        plan.learn("work", &soon(11.0), vec![]);
        assert_eq!(plan.share("work", 6.0), None, "too little to go by");
        plan.learn("work", &soon(15.0), vec![]);
        assert_eq!(plan.share("work", 2.0).unwrap().percent, 1.0);
        assert_eq!(plan.share(OWN, 0.5).unwrap().percent, 5.0);
        fs::remove_dir_all(folder).unwrap();
    }

    /// Not a test: what this PC's own chats say. Run it with `cargo test this_pc -- --ignored --nocapture`.
    #[test]
    #[ignore = "reads the transcripts on this PC"]
    fn this_pc() {
        let started = std::time::Instant::now();
        let since = milliseconds(&std::env::var("SINCE").unwrap()).unwrap();
        let spent = spent_since(&crate::providers::claude_past::transcript_folders(), since);
        println!("${spent:.2} in {:?}", started.elapsed());
    }
}
