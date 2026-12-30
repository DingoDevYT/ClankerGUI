//! More than one Claude account on one PC. Claude Code can keep each account's sign-in in a folder
//! of its own, while chats, skills and settings stay in the one place they share. This app never
//! reads a sign-in: it only tells Claude Code which folder to use.

use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::OnceLock,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::{process::Command, time::timeout};

use crate::providers::claude_cli;

/// The sign-in Claude Code has by itself, with or without this app.
pub const OWN: &str = "";
/// Where Claude Code looks for a sign-in, if that is not with everything else.
const SIGN_IN: &str = "CLAUDE_SECURESTORAGE_CONFIG_DIR";
const ANSWER_LIMIT: Duration = Duration::from_secs(20);
/// Someone has to find a password, and perhaps a phone.
const SIGN_IN_LIMIT: Duration = Duration::from_secs(15 * 60);

/// An account besides Claude Code's own.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    /// What the owner calls it.
    pub name: String,
    /// A small picture of it, as a `data:` address.
    #[serde(default)]
    pub picture: Option<String>,
    /// It may never be the one in use, so no chat works as it that was not given to it.
    #[serde(default)]
    pub only_assigned: bool,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountStatus {
    pub id: String,
    pub signed_in: bool,
    pub email: Option<String>,
    pub organization: Option<String>,
    /// Such as "max_20x" or "team".
    pub plan: Option<String>,
}

static HOME: OnceLock<PathBuf> = OnceLock::new();

/// Call once as the app starts.
pub fn prepare(data: &Path) {
    let _ = HOME.set(data.join("accounts"));
}

/// Where an account's sign-in is. None for Claude Code's own, which stays where it is.
pub fn folder(id: &str) -> Option<PathBuf> {
    HOME.get().filter(|_| id != OWN).map(|home| home.join(id))
}

/// Has Claude work as the account whose sign-in is in this folder.
pub fn use_sign_in(command: &mut Command, folder: Option<&Path>) {
    if let Some(folder) = folder {
        command.env(SIGN_IN, folder);
    }
}

/// The account whose sign-in is in this folder.
pub fn owner(folder: Option<&Path>) -> String {
    folder.and_then(Path::file_name).map(|name| name.to_string_lossy().into_owned()).unwrap_or(OWN.into())
}

/// For questions about the account itself. What Claude Code notes down about its owner goes in a
/// folder of its own too, or it would replace what it knows about the other one.
pub fn about(mut command: Command, id: &str) -> Command {
    let folder = folder(id);
    use_sign_in(&mut command, folder.as_deref());
    if let Some(folder) = folder {
        command.env("CLAUDE_CONFIG_DIR", folder.join("about"));
    }
    command
}

async fn ask(exe: &Path, id: &str, args: &[&str]) -> Result<std::process::Output, String> {
    let failed = |e: std::io::Error| format!("Could not ask Claude about an account: {e}");
    let answer = about(claude_cli::command(exe), id).stdin(Stdio::null()).args(args).output();
    timeout(ANSWER_LIMIT, answer).await.map_err(|_| "Claude took too long to answer.")?.map_err(failed)
}

pub async fn status(exe: &Path, id: &str) -> Result<AccountStatus, String> {
    // It ends with an error when nobody is signed in, but says so in its answer.
    let output = ask(exe, id, &["auth", "status", "--json"]).await?;
    Ok(read_status(id, &serde_json::from_slice(&output.stdout).unwrap_or_default()))
}

fn read_status(id: &str, said: &Value) -> AccountStatus {
    let text = |key: &str| said[key].as_str().filter(|text| !text.is_empty()).map(String::from);
    AccountStatus {
        id: id.into(),
        signed_in: said["loggedIn"] == true,
        email: text("email"),
        organization: text("orgName"),
        plan: text("planTier").or_else(|| text("subscriptionType")),
    }
}

/// Opens Claude Code's own sign-in, in a window of its own, and waits until that is over.
pub async fn sign_in(exe: &Path, id: &str) -> Result<(), String> {
    if let Some(folder) = folder(id) {
        fs::create_dir_all(folder.join("about")).map_err(|e| format!("Could not make room for the account: {e}"))?;
    }
    let mut command = about(claude_cli::command(Path::new("cmd.exe")), id);
    // Claude may ask for a code, so it needs a window. A launcher ending in .cmd would keep its
    // window open, unless another one runs it.
    command.raw_arg(format!(r#"/d /s /c "start "Sign in to Claude" /wait cmd /d /s /c ""{}" auth login --claudeai"""#, exe.display()));
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut window = command.spawn().map_err(|e| format!("Could not open the sign-in: {e}"))?;
    let _ = timeout(SIGN_IN_LIMIT, window.wait()).await;
    match status(exe, id).await?.signed_in {
        true => Ok(()),
        false => Err("That account is not signed in yet.".into()),
    }
}

/// Signs an account out and forgets it. Never does that to Claude Code's own.
pub async fn remove(exe: &Path, id: &str) -> Result<(), String> {
    let Some(folder) = folder(id).filter(|folder| folder.is_dir()) else { return Ok(()) };
    // Without internet it cannot sign out there, but its sign-in still goes from this PC.
    let _ = ask(exe, id, &["auth", "logout"]).await;
    fs::remove_dir_all(folder).map_err(|e| format!("Could not remove the account: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random;
    use serde_json::json;

    #[test]
    fn what_claude_says_about_an_account_is_read() {
        let said = json!({ "loggedIn": true, "email": "sam@example.com", "orgName": "Boats", "subscriptionType": "max", "planTier": "max_20x" });
        let status = read_status("a", &said);
        assert_eq!((status.signed_in, status.email.as_deref(), status.plan.as_deref()), (true, Some("sam@example.com"), Some("max_20x")));
        let nobody = json!({ "loggedIn": false, "authMethod": "none" });
        assert_eq!(read_status("a", &nobody), AccountStatus { id: "a".into(), ..Default::default() });
        assert!(!read_status("a", &Value::Null).signed_in);
    }

    /// A stand-in for Claude Code that keeps its "sign-in" where it is told to.
    #[tokio::test]
    async fn each_account_signs_in_to_a_folder_of_its_own() {
        let home = std::env::temp_dir().join(format!("clankergui accounts {}", random::<8>()));
        prepare(&home);
        fs::create_dir_all(&home).unwrap();
        let exe = home.join("claude.cmd");
        let script = "@echo off\r\n\
            if %2==login echo secret> \"%CLAUDE_SECURESTORAGE_CONFIG_DIR%\\.credentials.json\"\r\n\
            if %2==logout del \"%CLAUDE_SECURESTORAGE_CONFIG_DIR%\\.credentials.json\"\r\n\
            if not %2==status exit /b 0\r\n\
            if exist \"%CLAUDE_SECURESTORAGE_CONFIG_DIR%\\.credentials.json\" (echo {\"loggedIn\": true, \"email\": \"%CLAUDE_CONFIG_DIR:~-5%\"}) else (echo {\"loggedIn\": false})\r\n";
        fs::write(&exe, script).unwrap();
        assert!(!status(&exe, "work").await.unwrap().signed_in);
        sign_in(&exe, "work").await.unwrap();
        let known = status(&exe, "work").await.unwrap();
        assert_eq!((known.signed_in, known.email.as_deref()), (true, Some("about")));
        assert!(!status(&exe, "other").await.unwrap().signed_in, "accounts are kept apart");
        assert_eq!((folder(OWN), owner(None), owner(folder("work").as_deref())), (None, OWN.into(), "work".into()));
        remove(&exe, "work").await.unwrap();
        assert!(!folder("work").unwrap().exists());
        fs::remove_dir_all(home).unwrap();
    }
}
