use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex, Weak},
};

use serde::{Deserialize, Serialize};

use crate::{
    job::Limits,
    keeper::Kept,
    store::Settings,
};

/// The most all chats together may use of the processor, in percent.
pub const DEFAULT_TOTAL_CPU: u32 = 80;

/// How hard a chat may push. `cpu` and `memory` are percentages of the whole PC.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Pace {
    pub prompt: String,
    pub cpu: u32,
    pub memory: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct Paces {
    pub blitz: Pace,
    pub balanced: Pace,
    pub quiet: Pace,
}

impl Default for Pace {
    fn default() -> Self {
        Paces::default().balanced
    }
}

impl Default for Paces {
    fn default() -> Self {
        let pace = |prompt: &str, cpu, memory| Pace { prompt: prompt.trim().into(), cpu, memory };
        // Running out of memory makes a build crash, not slow down, so those limits are generous.
        Self {
            blitz: pace(include_str!("../prompts/blitz.md"), 75, 75),
            balanced: pace(include_str!("../prompts/balanced.md"), 45, 60),
            quiet: pace(include_str!("../prompts/quiet.md"), 20, 50),
        }
    }
}

impl Paces {
    fn get(&self, id: &str) -> &Pace {
        match id {
            "blitz" => &self.blitz,
            "quiet" => &self.quiet,
            _ => &self.balanced,
        }
    }
}

struct Live {
    /// As it was last set.
    pace: String,
    own_cpu: Option<u32>,
    kept: Weak<Kept>,
}

/// The running process of each chat.
static LIVE: Mutex<BTreeMap<String, Live>> = Mutex::new(BTreeMap::new());

/// `own_cpu` replaces the pace's share of the processor.
pub fn limits(settings: &Settings, pace: &str, own_cpu: Option<u32>) -> Limits {
    let Pace { cpu, memory, .. } = *settings.paces.get(pace);
    Limits { cpu: own_cpu.unwrap_or(cpu), memory, total_cpu: settings.total_cpu, idle: pace == "quiet" }
}

pub fn track(chat: &str, pace: &str, own_cpu: Option<u32>, kept: &Arc<Kept>) {
    let mut live = LIVE.lock().unwrap();
    live.retain(|_, chat| chat.kept.strong_count() > 0);
    live.insert(chat.into(), Live { pace: pace.into(), own_cpu, kept: Arc::downgrade(kept) });
}

/// Applies new limits at once, even in the middle of a reply. Call it after saving
/// settings, and with the chat, its pace and its own share after changing either.
pub fn apply(settings: &Settings, change: Option<(&str, &str, Option<u32>)>) {
    for (chat, Live { pace, own_cpu, kept }) in LIVE.lock().unwrap().iter_mut() {
        if let Some((_, new, cpu)) = change.filter(|(id, ..)| id == chat) {
            (*pace, *own_cpu) = (new.into(), cpu);
        }
        if let Some(kept) = kept.upgrade() {
            kept.limit(limits(settings, pace, *own_cpu));
        }
    }
}

/// What Claude is told on top of its own instructions: how to work here, how hard to push,
/// and last, so that they win, the user's own rules.
/// On `bypass` nobody wants to be asked.
pub fn instructions(settings: &Settings, pace: &str, bypass: bool) -> String {
    let working = include_str!("../prompts/working.md").trim();
    let free = if bypass { include_str!("../prompts/bypass.md").trim() } else { "" };
    let pace = settings.paces.get(pace).prompt.trim();
    let house = match settings.house_prompt.trim() {
        "" => String::new(),
        rules => format!("The user's house rules, for every chat. Where they differ from the above, follow these:\n\n{rules}"),
    };
    let parts = [working, free, pace, &house];
    parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("\n\n")
}

/// Goes in front of a message when a chat's instructions differ from what it was told.
pub fn note(instructions: &str) -> String {
    format!(
        "<system-reminder>\nThe user's house rules and pace for this chat are now as follows. \
         They replace any given earlier, including in the system prompt.\n\n{instructions}\n</system-reminder>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pace_sets_both_the_words_and_the_limits() {
        let mut settings = Settings::default();
        assert!(instructions(&settings, "quiet", false).ends_with(&settings.paces.quiet.prompt));
        let free = |bypass| instructions(&settings, "quiet", bypass).contains("This chat is on bypass");
        assert!(free(true) && !free(false));
        settings.house_prompt = " Use pnpm.\n".into();
        settings.total_cpu = 60;
        let told = instructions(&settings, "blitz", false);
        assert!(told.ends_with("\n\nUse pnpm.") && told.contains("\n\nPace: blitz.") && !told.contains("Pace: quiet."));
        assert_eq!(limits(&settings, "quiet", None), Limits { cpu: 20, memory: 50, total_cpu: 60, idle: true });
        assert_eq!(limits(&settings, "quiet", Some(35)), Limits { cpu: 35, memory: 50, total_cpu: 60, idle: true });
        assert!(!limits(&settings, "blitz", None).idle);

        let saved: Paces = serde_json::from_str(r#"{ "quiet": { "cpu": 10 } }"#).unwrap();
        assert_eq!((saved.quiet.cpu, &saved.blitz), (10, &Paces::default().blitz));
    }
}
