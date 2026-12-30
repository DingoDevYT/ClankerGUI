//! Tool servers the owner added to the Claude app, such as Blender. Claude Code does not know
//! about them, so a chat that moves here would lose its tools.

use std::{collections::BTreeMap, env, fs, path::Path};

use serde::Deserialize;
use serde_json::{Map, Value, json};

/// The list of extensions the owner installed, with how each is started.
#[derive(Deserialize)]
struct Installed {
    extensions: BTreeMap<String, Extension>,
}

#[derive(Deserialize)]
struct Extension {
    manifest: Manifest,
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    server: Server,
}

#[derive(Deserialize)]
struct Server {
    mcp_config: Start,
}

#[derive(Deserialize)]
struct Start {
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    env: BTreeMap<String, String>,
    #[serde(default)]
    platform_overrides: BTreeMap<String, Override>,
}

#[derive(Deserialize)]
struct Override {
    command: Option<String>,
    args: Option<Vec<String>>,
    #[serde(default)]
    env: BTreeMap<String, String>,
}

/// What the owner chose for one extension.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Choices {
    #[serde(default)]
    is_enabled: bool,
    #[serde(default)]
    user_config: Map<String, Value>,
}

/// What Claude Code calls the tools that work in the owner's own Chrome.
pub const CHROME: &str = "claude-in-chrome";

/// Whether the owner has Claude in Chrome on for every session. Claude Code only looks at this
/// in a terminal, so chats here have to ask for it.
pub fn chrome() -> bool {
    let folder = env::var_os("CLAUDE_CONFIG_DIR").or_else(|| env::var_os("USERPROFILE"));
    folder.and_then(|folder| fs::read_to_string(Path::new(&folder).join(".claude.json")).ok()).is_some_and(|text| wants_chrome(&text))
}

fn wants_chrome(settings: &str) -> bool {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Wanted {
        claude_in_chrome_default_enabled: Option<bool>,
    }
    serde_json::from_str::<Wanted>(settings).is_ok_and(|wanted| wanted.claude_in_chrome_default_enabled == Some(true))
}

/// The servers to start, by name, in the form `--mcp-config` takes. Empty without the Claude app.
pub fn servers() -> Map<String, Value> {
    env::var_os("APPDATA").map(|data| find(&Path::new(&data).join("Claude"))).unwrap_or_default()
}

fn find(app: &Path) -> Map<String, Value> {
    let read = |path: &Path| fs::read_to_string(path).ok();
    let installed = read(&app.join("extensions-installations.json")).and_then(|text| serde_json::from_str::<Installed>(&text).ok());
    let extensions = installed.map(|list| list.extensions).unwrap_or_default().into_iter();
    let server = |(id, Extension { manifest }): (String, Extension)| {
        let folder = app.join("Claude Extensions").join(&id);
        let choices = read(&app.join("Claude Extensions Settings").join(format!("{id}.json")))?;
        let choices: Choices = serde_json::from_str(&choices).ok()?;
        let start = start(manifest.server.mcp_config, &folder, &choices.user_config)?;
        (choices.is_enabled && folder.is_dir()).then_some((manifest.name, start))
    };
    extensions.filter_map(server).collect()
}

/// None if it needs something only the Claude app can fill in, such as a key it keeps encrypted.
fn start(server: Start, folder: &Path, chosen: &Map<String, Value>) -> Option<Value> {
    let Start { mut command, mut args, mut env, mut platform_overrides } = server;
    if let Some(windows) = platform_overrides.remove("win32") {
        command = windows.command.unwrap_or(command);
        args = windows.args.unwrap_or(args);
        env.extend(windows.env);
    }
    let folder = folder.to_string_lossy();
    // The Claude app starts it inside its own folder, where uv finds what belongs to it.
    if command == "uv" {
        args.splice(0..0, ["--directory".to_string(), folder.to_string()]);
    }
    let fill = |text: &String| -> Option<String> {
        let mut text = text.replace("${__dirname}", &folder).replace("${/}", "\\");
        for (key, value) in chosen {
            let value = value.as_str().map_or_else(|| value.to_string(), String::from);
            text = text.replace(&format!("${{user_config.{key}}}"), &value);
        }
        (!text.contains("${") && !text.contains("__encrypted__")).then_some(text)
    };
    let args: Vec<String> = args.iter().map(fill).collect::<Option<_>>()?;
    let env: BTreeMap<String, String> = env.iter().map(|(key, value)| Some((key.clone(), fill(value)?))).collect::<Option<_>>()?;
    Some(json!({ "command": fill(&command)?, "args": args, "env": env }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::random;

    #[test]
    fn chrome_follows_the_owners_choice_in_claude_code() {
        assert!(wants_chrome(r#"{ "projects": { "a": 1 }, "claudeInChromeDefaultEnabled": true }"#));
        for off in [r#"{ "claudeInChromeDefaultEnabled": false }"#, "{}", "", "[]"] {
            assert!(!wants_chrome(off), "{off}");
        }
    }

    #[test]
    fn extensions_that_are_on_start_the_way_the_claude_app_does() {
        let app = env::temp_dir().join(format!("clankergui-extensions-{}", random::<8>()));
        assert!(find(&app).is_empty());
        let mut list = Map::new();
        let mut add = |id: &str, server: Value, choices: Value| {
            fs::create_dir_all(app.join("Claude Extensions").join(id)).unwrap();
            fs::create_dir_all(app.join("Claude Extensions Settings")).unwrap();
            fs::write(app.join("Claude Extensions Settings").join(format!("{id}.json")), choices.to_string()).unwrap();
            list.insert(id.into(), json!({ "version": "1", "manifest": { "name": id, "server": { "type": "x", "mcp_config": server } } }));
        };
        let on = json!({ "isEnabled": true });
        add("Blender", json!({ "command": "uv", "args": ["run", "blender-mcp"] }), on.clone());
        add("Off", json!({ "command": "node" }), json!({ "isEnabled": false }));
        let args = json!(["${__dirname}/server.js", "${user_config.level}"]);
        let windows = json!({ "win32": { "command": "node.exe", "env": { "A": "b" } } });
        add("Notes", json!({ "command": "node", "args": args, "platform_overrides": windows }), json!({ "isEnabled": true, "userConfig": { "level": 3 } }));
        add("Locked", json!({ "command": "node", "env": { "KEY": "${user_config.key}" } }), on);
        fs::write(app.join("extensions-installations.json"), json!({ "extensions": list }).to_string()).unwrap();

        let found = find(&app);
        let folder = |id: &str| app.join("Claude Extensions").join(id).to_string_lossy().into_owned();
        assert_eq!(found.keys().collect::<Vec<_>>(), ["Blender", "Notes"]);
        assert_eq!(found["Blender"], json!({ "command": "uv", "args": ["--directory", folder("Blender"), "run", "blender-mcp"], "env": {} }));
        let expected = json!({ "command": "node.exe", "args": [folder("Notes") + "/server.js", "3"], "env": { "A": "b" } });
        assert_eq!(found["Notes"], expected);
        fs::remove_dir_all(app).unwrap();
    }
}
