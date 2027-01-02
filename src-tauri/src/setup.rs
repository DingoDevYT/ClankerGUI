use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Leave {
    No,
    #[default]
    Ask,
    Yes,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Can {
    pub edit: Leave,
    pub run: Leave,
    pub web: Leave,
    pub publish: Leave,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Job {
    Fix,
    Game,
    App,
    Write,
    Research,
    Video,
}

/// What the setup screen decided for a chat.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct ChatSetup {
    pub job: Option<Job>,
    pub goal: String,
    /// Files and folders to read first.
    pub files: Vec<String>,
    pub note: String,
    pub skills: Vec<String>,
    /// Tool servers the chat may use; None leaves them all on.
    pub tools: Option<Vec<String>>,
    pub can: Can,
    /// Replaces the pace's share of the processor, in percent.
    pub cpu: Option<u32>,
}

/// Leaves the model or effort to Claude Code.
pub fn usual() -> String {
    "default".into()
}

/// Saved choices that start a chat in one tap.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Loadout {
    pub id: String,
    pub name: String,
    pub cwd: Option<String>,
    pub pace: String,
    #[serde(default = "usual")]
    pub model: String,
    #[serde(default = "usual")]
    pub effort: String,
    pub setup: ChatSetup,
}

/// The tool Claude asks the owner something with, and gives answers to choose from.
pub const QUESTIONS: &str = "AskUserQuestion";

const EDITS: [&str; 3] = ["Edit", "Write", "NotebookEdit"];
/// Everything inside the chat's folder. As a denial it also covers what shell commands write there.
const FOLDER: &str = "Edit(./**)";
const COMMANDS: [&str; 3] = ["Bash", "PowerShell", "Monitor"];
const WEB: [&str; 2] = ["WebFetch", "WebSearch"];

/// The usual ways to send things out, for both shells. A pattern cannot catch a script
/// that does the same, so this is a safety net and not a wall.
const SENDING: &str = "\
git push *|*git push*|git -C * push|git -C * push *|git -c * push|git -c * push *|gh *|glab *|\
npm publish *|pnpm publish *|yarn publish *|yarn npm publish *|bun publish *|cargo publish *|twine upload *|docker push *|\
vercel *|npx *vercel*|netlify *|npx *netlify*|wrangler *deploy*|npx *wrangler*deploy*|firebase deploy*|npx *firebase*deploy*|\
supabase *deploy*|supabase *push*|npx *supabase*deploy*|npx *supabase*push*|butler push *|rojo upload *|scp *|sftp *|\
curl *-d *|curl *--data*|curl *-F *|curl *--form*|curl *-T *|curl *--upload-file*|curl *--json*|curl *X P*|curl *--request P*|wget *--post*";
const POWERSHELL_SENDING: &str = "\
Invoke-WebRequest *-Method P*|Invoke-WebRequest *-Body*|Invoke-WebRequest *-InFile*|iwr *-Method P*|iwr *-Body*|iwr *-InFile*|\
Invoke-RestMethod *-Method P*|Invoke-RestMethod *-Body*|Invoke-RestMethod *-InFile*|irm *-Method P*|irm *-Body*|irm *-InFile*";
const SENDING_TOOLS: [&str; 8] = [
    "Artifact",
    "mcp__*__*send*",
    "mcp__*__*reply*",
    "mcp__*__*forward*",
    "mcp__*__*publish*",
    "mcp__*__*upload*",
    "mcp__*__*deploy_*",
    "mcp__*__create_deployment",
];

fn sending() -> Vec<String> {
    let rules = |tool: &str, patterns: &str| -> Vec<String> {
        patterns.split('|').map(|pattern| format!("{tool}({pattern})")).collect()
    };
    let tools = SENDING_TOOLS.map(String::from).to_vec();
    [rules("Bash", SENDING), rules("PowerShell", SENDING), rules("PowerShell", POWERSHELL_SENDING), tools].concat()
}

/// Goes before the brief when a chat's setup is changed later on.
pub const CHANGED: &str = "The user changed the settings of this chat. They replace what you were told about it before.";

/// Command line options that hold Claude to a setup. Denials beat questions, and both beat
/// permissions, wherever they are written down, so the owner's own rules keep their force.
/// `servers` are all the tool servers Claude would otherwise load.
pub fn flags(setup: Option<&ChatSetup>, servers: &[String]) -> Vec<String> {
    let (mut allow, mut ask, mut deny, mut settings) = (vec![], vec![], vec![], json!({}));
    if let Some(ChatSetup { can, tools, .. }) = setup {
        let mut rule = |leave, yes: &[&str], no: &[&str]| match leave {
            Leave::Yes => allow.extend(yes.iter().map(|r| r.to_string())),
            Leave::Ask => {}
            Leave::No => deny.extend(no.iter().map(|r| r.to_string())),
        };
        rule(can.edit, &[FOLDER], &[&EDITS[..], &[FOLDER]].concat());
        rule(can.run, &COMMANDS, &COMMANDS);
        rule(can.web, &WEB, &WEB);
        match can.publish {
            Leave::No => deny.extend(sending()),
            Leave::Ask => ask = sending(),
            Leave::Yes => {}
        }
        if let Some(tools) = tools {
            let unwanted = servers.iter().filter(|name| !tools.contains(name));
            // An allowlist would be simpler, but it adds to the owner's own instead of narrowing it.
            settings["deniedMcpServers"] = unwanted.map(|name| json!({ "serverName": name })).collect();
            if !tools.iter().any(|name| name.starts_with("claude.ai ")) {
                settings["disableClaudeAiConnectors"] = json!(true);
            }
        }
    }
    if !ask.is_empty() {
        settings["permissions"] = json!({ "ask": ask });
    }
    let mut flags: Vec<String> = vec![];
    for (option, rules) in [("--disallowedTools", deny), ("--allowedTools", allow)] {
        if !rules.is_empty() {
            flags.push(option.into());
            flags.extend(rules);
        }
    }
    if settings != json!({}) {
        flags.extend(["--settings".into(), settings.to_string()]);
    }
    flags
}

/// The same options as this version gives. Those before 0.12 could not show Claude's questions, so they
/// kept it from asking any.
pub fn with_questions(flags: &[String]) -> Vec<String> {
    let mut flags: Vec<String> = flags.iter().filter(|flag| *flag != QUESTIONS).cloned().collect();
    let denied = flags.iter().position(|flag| flag == "--disallowedTools");
    if let Some(at) = denied && flags.get(at + 1).is_none_or(|next| next.starts_with("--")) {
        flags.remove(at);
    }
    flags
}

impl ChatSetup {
    /// What Claude is told before the chat's first message, if there is anything to tell. `bypass` goes before "Ask".
    pub fn brief(&self, message: &str, bypass: bool) -> Option<String> {
        let list = |items: &[String]| items.iter().map(|item| format!("\n- {item}")).collect::<String>();
        let job = self.job.map(|job| match job {
            Job::Fix => {
                "fixing a bug. Make the bug happen before you change anything, find the cause instead of \
                 covering the symptom, then show that the same steps no longer cause it"
            }
            Job::Game => {
                "game development. Get something playable early and improve it from there. How it feels to play \
                 counts as much as whether the code runs, so try each change in the game or engine whenever you can"
            }
            Job::App => {
                "building an app. Get the main thing it does working from start to finish first, then add the rest. \
                 Run it and use it the way a person would before you call any part done"
            }
            Job::Write => {
                "writing. Match the voice of anything the user has written or given you. Put the text itself first \
                 and keep remarks about it short"
            }
            Job::Research => {
                "research. Go to the original sources, say where each important claim comes from, and keep what is \
                 certain apart from what is a guess. Start the answer with the conclusion"
            }
            Job::Video => {
                "making a video. Settle the script and timing before rendering, try out short pieces at low quality, \
                 and look at frames of the result yourself before you call it done"
            }
        });
        let (goal, note) = (self.goal.trim(), self.note.trim());
        let lines = [
            job.map(|job| format!("This chat is for {job}.")),
            (!goal.is_empty() && !message.trim().starts_with(goal)).then(|| format!("Goal: {goal}")),
            (!note.is_empty()).then(|| format!("Good to know: {note}")),
            (!self.files.is_empty()).then(|| format!("Read these first:{}", list(&self.files))),
            (!self.skills.is_empty()).then(|| {
                format!("Skills picked for this chat. Load each one only once the work calls for it:{}", list(&self.skills))
            }),
            (self.can.edit == Leave::No).then(|| "Do not change any files, by any route.".into()),
            match self.can.publish {
                Leave::No => Some("Do not push, publish, deploy, send or post anything online, by any route.".into()),
                Leave::Ask if !bypass => Some("Ask before you push, publish, deploy, send or post anything online.".into()),
                Leave::Ask | Leave::Yes => None,
            },
        ];
        let lines: Vec<String> = lines.into_iter().flatten().collect();
        (!lines.is_empty()).then(|| lines.join("\n\n"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn setup(edit: Leave, run: Leave, web: Leave, publish: Leave) -> ChatSetup {
        ChatSetup { can: Can { edit, run, web, publish }, ..Default::default() }
    }

    /// The values after an option, up to the next one.
    fn after(flags: &[String], option: &str) -> Vec<String> {
        let start = flags.iter().position(|f| f == option).map_or(flags.len(), |i| i + 1);
        flags[start..].iter().take_while(|f| !f.starts_with("--")).cloned().collect()
    }

    fn settings(flags: &[String]) -> Value {
        after(flags, "--settings").first().map_or(Value::Null, |json| serde_json::from_str(json).unwrap())
    }

    #[test]
    fn each_answer_becomes_its_rules() {
        use Leave::*;
        assert!(flags(None, &["Blender".into()]).is_empty());

        let yes = flags(Some(&setup(Yes, Yes, Yes, Yes)), &[]);
        assert!(after(&yes, "--disallowedTools").is_empty());
        assert_eq!(after(&yes, "--allowedTools"), ["Edit(./**)", "Bash", "PowerShell", "Monitor", "WebFetch", "WebSearch"]);
        assert!(settings(&yes).is_null());

        let no = flags(Some(&setup(No, No, No, No)), &[]);
        let denied = after(&no, "--disallowedTools");
        for rule in ["Edit", "Write", "NotebookEdit", "Edit(./**)", "Bash", "PowerShell", "Monitor", "WebFetch", "WebSearch"] {
            assert!(denied.iter().any(|d| d == rule), "{rule}");
        }
        assert!(after(&no, "--allowedTools").is_empty());

        let asks = flags(Some(&setup(Ask, Ask, Ask, Ask)), &[]);
        assert!(asks.iter().all(|flag| flag != "--disallowedTools" && flag != "--allowedTools"));
    }

    #[test]
    fn rules_from_before_claude_could_ask_count_as_the_same() {
        let list = |flags: &[&str]| -> Vec<String> { flags.iter().map(|flag| flag.to_string()).collect() };
        for (old, new) in [
            (&["--disallowedTools", "AskUserQuestion", "--add-dir", "x"][..], &["--add-dir", "x"][..]),
            (&["--disallowedTools", "AskUserQuestion"], &[]),
            (&["--disallowedTools", "AskUserQuestion", "Bash", "--add-dir", "x"], &["--disallowedTools", "Bash", "--add-dir", "x"]),
            (&["--add-dir", "x"], &["--add-dir", "x"]),
        ] {
            assert_eq!(with_questions(&list(old)), list(new));
        }
    }

    #[test]
    fn sending_is_held_back_even_when_commands_are_free() {
        use Leave::*;
        let push = |list: Vec<String>| ["Bash(git push *)", "PowerShell(gh *)", "mcp__*__*send*"].iter().all(|r| list.iter().any(|l| l == r));
        let no = flags(Some(&setup(Ask, Yes, Ask, No)), &[]);
        assert!(push(after(&no, "--disallowedTools")) && after(&no, "--allowedTools").contains(&"Bash".into()));

        let ask = flags(Some(&setup(Ask, Yes, Ask, Ask)), &[]);
        assert!(after(&ask, "--disallowedTools").is_empty());
        assert!(push(serde_json::from_value(settings(&ask)["permissions"]["ask"].clone()).unwrap()));

        // A claude.cmd launcher goes through cmd.exe, which takes 8191 characters.
        for flags in [no, ask] {
            assert!(flags.iter().map(|f| f.len() + 3 + f.matches('"').count()).sum::<usize>() < 7500);
        }
    }

    #[test]
    fn only_the_chosen_tool_servers_load() {
        let servers = ["Blender", "Unity", "claude.ai Gmail"].map(String::from);
        let with = |tools: Option<&[&str]>| {
            let tools = tools.map(|t| t.iter().map(|t| t.to_string()).collect());
            settings(&flags(Some(&ChatSetup { tools, ..setup(Leave::Yes, Leave::Yes, Leave::Yes, Leave::Yes) }), &servers))
        };
        assert!(with(None).is_null());
        let denied = |settings: &Value| -> Vec<String> {
            let names = settings["deniedMcpServers"].as_array().unwrap().iter();
            names.map(|s| s["serverName"].as_str().unwrap().into()).collect()
        };
        let blender = with(Some(&["Blender"]));
        assert_eq!(denied(&blender), ["Unity", "claude.ai Gmail"]);
        assert_eq!(blender["disableClaudeAiConnectors"], true);
        let gmail = with(Some(&["claude.ai Gmail"]));
        assert_eq!(denied(&gmail), ["Blender", "Unity"]);
        assert!(gmail["disableClaudeAiConnectors"].is_null());
        assert_eq!(denied(&with(Some(&[]))).len(), 3);
    }

    #[test]
    fn the_brief_says_only_what_was_chosen() {
        let free = setup(Leave::Yes, Leave::Yes, Leave::Yes, Leave::Yes);
        assert_eq!(free.brief("hi", false), None);
        let asks = setup(Leave::Yes, Leave::Yes, Leave::Yes, Leave::Ask);
        assert!(asks.brief("hi", false).unwrap().starts_with("Ask before you push") && asks.brief("hi", true).is_none());
        let full = ChatSetup {
            job: Some(Job::Game),
            goal: " Rebuild the fishing HUD ".into(),
            files: vec![r"C:\game\hud-notes.md".into()],
            note: "Keep the old frame rate".into(),
            skills: vec!["impeccable".into(), "short".into()],
            can: Can { publish: Leave::No, ..free.can },
            ..free.clone()
        };
        // The goal is already the message when nothing else was typed.
        let brief = full.brief("Rebuild the fishing HUD\n\nAttached:\n- a.png", true).unwrap();
        let (job, rest) = brief.split_once("\n\n").unwrap();
        assert!(job.starts_with("This chat is for game development. Get something playable early") && !job.contains("  "));
        assert_eq!(
            rest,
            "Good to know: Keep the old frame rate\n\n\
             Read these first:\n- C:\\game\\hud-notes.md\n\n\
             Skills picked for this chat. Load each one only once the work calls for it:\n- impeccable\n- short\n\n\
             Do not push, publish, deploy, send or post anything online, by any route."
        );
        assert!(full.brief("Start with the bait icon", false).unwrap().contains("\n\nGoal: Rebuild the fishing HUD\n\n"));
    }

    #[test]
    fn a_setup_from_the_screen_is_understood() {
        let sent = json!({
            "job": "game", "goal": "x", "files": [], "note": "", "skills": ["short"], "tools": ["Blender"],
            "can": { "edit": "yes", "run": "ask", "web": "yes", "publish": "no" }, "cpu": 45
        });
        let read: ChatSetup = serde_json::from_value(sent.clone()).unwrap();
        assert_eq!((read.job, read.can.publish, read.cpu), (Some(Job::Game), Leave::No, Some(45)));
        assert_eq!(serde_json::to_value(&read).unwrap(), sent);
    }
}
