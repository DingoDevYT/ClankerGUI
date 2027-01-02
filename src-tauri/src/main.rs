#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod accounts;
mod allowance;
mod clipboard;
mod conversation;
mod hub;
mod images;
mod job;
mod keeper;
mod media;
mod overnight;
mod pace;
mod providers;
mod remote;
mod report;
mod setup;
mod store;
mod styles;
mod util;

use std::{
    collections::{BTreeMap, HashMap},
    fs,
    path::{Component, Path, PathBuf},
    sync::Arc,
    thread,
    time::Duration,
};

use accounts::AccountStatus;
use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::STANDARD};
use hub::{ChatOptions, Client, Draft, FRESH, FetchedConversation, Hub, SaveIn, SendRequest, ServerEvent, Snapshot, Which};
use media::Media;
use overnight::{Overnight, Plan, UsageWindow};
use providers::{Catalog, Decision, ProviderRegistry, ProviderStatus, claude_past::Finder};
use remote::{Pairing, Remote, RemoteStatus, Updates};
use report::Report;
use store::{Arrangement, Settings, Store};
use styles::{ADDON_HEADERS, Styles};
use tauri::{
    AppHandle, Manager, RunEvent, State,
    http::{Response, header},
    ipc::{Channel, InvokeBody, Request},
};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How often to look for chats the owner had in the Claude app or a terminal.
const LOOK_EVERY: Duration = Duration::from_secs(60);

/// Previews run model-written HTML: scripts and styles may come from common CDNs, but
/// the page gets no network requests of its own and no access to the app.
const PREVIEW_CSP: &str = "default-src 'none'; \
    script-src 'unsafe-inline' 'unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com; \
    style-src 'unsafe-inline' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com https://fonts.googleapis.com; \
    font-src data: https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://fonts.gstatic.com; \
    img-src data: blob:; media-src data: blob:; sandbox allow-scripts";
/// Holds previews to the same hosts for WebRTC and early connections, which the policy above leaves out.
const PREVIEW_CONNECTIONS: &str = "(\"https://cdnjs.cloudflare.com/*\" \"https://cdn.jsdelivr.net/*\" \"https://unpkg.com/*\" \
    \"https://fonts.googleapis.com/*\" \"https://fonts.gstatic.com/*\")";

#[tauri::command(async)]
fn connect(hub: State<Arc<Hub>>, events: Channel<ServerEvent>) -> Result<Snapshot, String> {
    hub.connect_desktop(events)
}

#[tauri::command]
async fn provider_status(hub: State<'_, Arc<Hub>>, provider: String) -> Result<ProviderStatus, String> {
    hub.provider_status(&provider).await
}

#[tauri::command]
async fn provider_catalog(
    hub: State<'_, Arc<Hub>>,
    provider: String,
    cwd: String,
    account: Option<String>,
) -> Result<Catalog, String> {
    hub.provider_catalog(&provider, &cwd, account).await
}

#[tauri::command]
async fn accounts(hub: State<'_, Arc<Hub>>) -> Result<Vec<AccountStatus>, String> {
    hub.accounts().await
}

#[tauri::command(async)]
fn account_add(hub: State<Arc<Hub>>, name: String) -> Result<String, String> {
    hub.add_account(&name)
}

/// Comes back once the sign-in window is closed.
#[tauri::command]
async fn account_sign_in(hub: State<'_, Arc<Hub>>, id: String) -> Result<(), String> {
    hub.sign_in(&id).await
}

#[tauri::command]
async fn account_remove(hub: State<'_, Arc<Hub>>, id: String) -> Result<(), String> {
    hub.remove_account(&id).await
}

#[tauri::command]
async fn get_conversation(hub: State<'_, Arc<Hub>>, id: String) -> Result<FetchedConversation, String> {
    hub.open(&id).await
}

/// Someone is back, and may have been busy on claude.ai meanwhile.
#[tauri::command]
async fn look_in_cloud(hub: State<'_, Arc<Hub>>) -> Result<(), String> {
    hub.look_in_cloud(FRESH).await;
    Ok(())
}

/// Downloads files a cloud session sent, and says where each of them is now.
#[tauri::command]
async fn fetch_files(
    hub: State<'_, Arc<Hub>>,
    conversation_id: String,
    ids: Vec<String>,
    into: SaveIn,
) -> Result<HashMap<String, PathBuf>, String> {
    hub.fetch_files(&conversation_id, &ids, into).await
}

/// Where those are that were downloaded before.
#[tauri::command(async)]
fn file_places(hub: State<Arc<Hub>>, ids: Vec<String>) -> Result<HashMap<String, PathBuf>, String> {
    hub.store.fetched(&ids)
}

#[tauri::command(async)]
fn send_message(hub: State<Arc<Hub>>, request: SendRequest) -> Result<(), String> {
    hub.send(request.conversation_id, request.draft, Some(request.options), Client::Desktop)
}

#[tauri::command]
async fn edit_message(
    hub: State<'_, Arc<Hub>>,
    conversation_id: String,
    message_id: String,
    draft: Draft,
    files: bool,
) -> Result<(), String> {
    hub.edit(&conversation_id, &message_id, draft, files, Client::Desktop).await
}

#[tauri::command(async)]
fn remove_queued(hub: State<Arc<Hub>>, conversation_id: String, item_id: String) -> Option<Draft> {
    hub.remove_queued(&conversation_id, &item_id)
}

#[tauri::command(async)]
fn send_now(hub: State<Arc<Hub>>, conversation_id: String, item_id: String) {
    hub.send_now(&conversation_id, &item_id);
}

/// Ends one thing that runs in the background of a chat.
#[tauri::command]
async fn stop_job(hub: State<'_, Arc<Hub>>, conversation_id: String, job_id: String) -> Result<(), String> {
    hub.stop_job(&conversation_id, &job_id).await
}

#[tauri::command(async)]
fn stop_message(hub: State<Arc<Hub>>, conversation_id: String) {
    hub.stop(&conversation_id);
}

#[tauri::command(async)]
fn answer_permission(
    hub: State<Arc<Hub>>,
    conversation_id: String,
    request_id: String,
    decision: Decision,
    message: Option<String>,
    answers: Option<BTreeMap<String, String>>,
) {
    hub.answer(&conversation_id, request_id, decision, message, answers.unwrap_or_default());
}

#[tauri::command(async)]
fn set_chat_options(hub: State<Arc<Hub>>, conversation_id: String, options: ChatOptions) -> Result<(), String> {
    hub.set_options(&conversation_id, options, &Client::Desktop)
}

#[tauri::command]
async fn rename_conversation(hub: State<'_, Arc<Hub>>, id: String, title: String) -> Result<(), String> {
    hub.rename(&id, title).await
}

#[tauri::command(async)]
fn arrange(hub: State<Arc<Hub>>, arrangement: Arrangement) -> Result<(), String> {
    hub.arrange(arrangement)
}

#[tauri::command]
async fn archive_conversation(hub: State<'_, Arc<Hub>>, id: String, archived: bool) -> Result<(), String> {
    hub.archive(&id, archived).await
}

#[tauri::command]
async fn delete_conversation(hub: State<'_, Arc<Hub>>, id: String) -> Result<(), String> {
    hub.delete(&id).await
}

#[tauri::command(async)]
fn save_settings(hub: State<Arc<Hub>>, settings: Settings) -> Result<(), String> {
    hub.save_settings(settings, &Client::Desktop)
}

#[tauri::command(async)]
fn save_image(hub: State<Arc<Hub>>, request: Request) -> Result<PathBuf, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected image data.".into());
    };
    hub.save_image(bytes)
}

/// Saves a pasted file. Its name comes along as a header, encoded because those only hold plain text.
#[tauri::command(async)]
fn save_file(hub: State<Arc<Hub>>, request: Request) -> Result<PathBuf, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected a file.".into());
    };
    let name = request.headers().get("name").and_then(|name| STANDARD.decode(name).ok());
    hub.save_file(&String::from_utf8_lossy(&name.unwrap_or_default()), bytes)
}

#[tauri::command(async)]
fn copied_files() -> Vec<PathBuf> {
    clipboard::files()
}

#[tauri::command(async)]
fn media(
    hub: State<Arc<Hub>>,
    conversation_id: String,
    which: Which,
) -> Result<HashMap<String, Vec<Media>>, String> {
    hub.media(&conversation_id, which)
}

/// Where the page can load one file, if it is something to look at or listen to.
#[tauri::command(async)]
fn media_file(hub: State<Arc<Hub>>, path: PathBuf) -> Option<String> {
    hub.shelf.put(&path)
}

#[tauri::command]
async fn pin_conversation(hub: State<'_, Arc<Hub>>, id: String, pinned: bool) -> Result<(), String> {
    hub.pin(&id, pinned).await
}

#[tauri::command(async)]
fn set_chat_icon(hub: State<Arc<Hub>>, id: String, icon: Option<String>, tint: Option<u8>) -> Result<(), String> {
    hub.set_icon(&id, icon, tint)
}

/// For previewing a page Claude wrote; the size limit keeps a wrong path from filling memory.
fn read_text(path: &Path) -> Result<String, String> {
    let size = fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > 5_000_000 {
        return Err("That file is too large to preview.".into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command(async)]
fn read_text_file(path: PathBuf) -> Result<String, String> {
    read_text(&path)
}

#[tauri::command(async)]
fn set_preview(hub: State<Arc<Hub>>, html: String) -> String {
    format!("http://preview.localhost/{}", hub.add_preview(html))
}

#[tauri::command(async)]
fn styles(hub: State<Arc<Hub>>, styles: State<Arc<Styles>>, action: styles::Action) -> Result<serde_json::Value, String> {
    styles.run(&hub, action, &Client::Desktop)
}

#[tauri::command]
async fn set_remote_control(
    hub: State<'_, Arc<Hub>>,
    conversation_id: String,
    enabled: bool,
) -> Result<Option<String>, String> {
    hub.set_remote_control(&conversation_id, Some(enabled)).await
}

#[tauri::command]
async fn follow_remote_setting(hub: State<'_, Arc<Hub>>) -> Result<(), String> {
    hub.follow_remote_setting().await
}

#[tauri::command]
async fn usage(hub: State<'_, Arc<Hub>>, account: Option<String>) -> Result<Vec<UsageWindow>, String> {
    hub.overnight()?.usage(account).await
}

#[tauri::command]
async fn overnight_start(hub: State<'_, Arc<Hub>>, plan: Plan) -> Result<(), String> {
    hub.overnight()?.start(plan).await
}

#[tauri::command]
async fn overnight_end(hub: State<'_, Arc<Hub>>, report: bool) -> Result<(), String> {
    hub.overnight()?.end(report);
    Ok(())
}

#[tauri::command(async)]
fn morning_reports(hub: State<Arc<Hub>>) -> Result<Vec<Report>, String> {
    Ok(hub.overnight()?.reports())
}

#[tauri::command(async)]
fn remote_status(remote: State<Arc<Remote>>) -> Result<RemoteStatus, String> {
    remote.status()
}

#[tauri::command]
async fn remote_enable(
    remote: State<'_, Arc<Remote>>,
    enabled: bool,
    at_home: Option<bool>,
) -> Result<RemoteStatus, String> {
    remote.enable(enabled, at_home).await
}

#[tauri::command(async)]
fn remote_pair(remote: State<Arc<Remote>>) -> Result<Pairing, String> {
    remote.pair()
}

#[tauri::command(async)]
fn remote_revoke(remote: State<Arc<Remote>>, id: String) -> Result<RemoteStatus, String> {
    remote.revoke(&id)
}

async fn find_update(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    updater.check().await.map_err(|e| format!("Could not check for updates: {e}"))
}

/// Versions from the repo.
struct Updater(AppHandle);

#[async_trait]
impl Updates for Updater {
    async fn check(&self) -> Result<Option<String>, String> {
        Ok(find_update(&self.0).await?.map(|update| update.version))
    }

    async fn install(&self) -> Result<(), String> {
        let update = find_update(&self.0).await?.ok_or("This is the newest version.")?;
        let installer = update.download(|_, _| {}, || {}).await.map_err(|e| format!("Could not download the update: {e}"))?;
        // Installing ends the app at once, without `RunEvent::Exit`.
        self.0.state::<Arc<Hub>>().save_running();
        update.install(installer).map_err(|e| format!("Could not start the update: {e}"))
    }
}

#[tauri::command]
async fn update_check(app: AppHandle) -> Result<Option<String>, String> {
    Updater(app).check().await
}

#[tauri::command]
async fn update_install(app: AppHandle) -> Result<(), String> {
    Updater(app).install().await
}

/// Which file of the web app a phone's request means, or None if it tries to leave the folder.
fn asset_path(path: &str) -> Option<&str> {
    let path = path.trim_start_matches('/');
    let inside = Path::new(path).components().all(|c| matches!(c, Component::Normal(_)));
    let is_file = path.rsplit('/').next().is_some_and(|name| name.contains('.'));
    inside.then_some(if is_file { path } else { "index.html" })
}

fn asset(app: &AppHandle, path: &str) -> Option<(Vec<u8>, String)> {
    let path = asset_path(path)?;
    let asset = app.asset_resolver().get(path.into())?;
    // Tauri answers with the start page, the only file with a CSP, when there is no such file.
    if asset.csp_header.is_some() && path != "index.html" {
        return None;
    }
    let manifest = path.ends_with(".webmanifest");
    Some((asset.bytes, if manifest { "application/manifest+json".into() } else { asset.mime_type }))
}

fn main() {
    if keeper::run_if_asked() {
        return;
    }
    tauri::Builder::default()
        // Two at once would both write to the same chats, so a second start shows the first. This has to come first.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_uri_scheme_protocol("preview", |context, request| {
            let path = request.uri().path().trim_start_matches('/');
            if let Some(id) = path.strip_prefix("addon/") {
                let page = context.app_handle().state::<Arc<Styles>>().page(id).unwrap_or_default();
                let start = Response::builder();
                let response = ADDON_HEADERS.iter().fold(start, |response, (name, value)| response.header(*name, *value));
                return response.body(page.into_bytes()).expect("add-on headers are valid");
            }
            let hub = context.app_handle().state::<Arc<Hub>>();
            let html = hub.preview(path);
            Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .header("Content-Security-Policy", PREVIEW_CSP)
                .header("Connection-Allowlist", PREVIEW_CONNECTIONS)
                .header("Cache-Control", "no-store")
                .body(html.unwrap_or_default().into_bytes())
                .expect("preview headers are valid")
        })
        .register_asynchronous_uri_scheme_protocol("media", |context, request, responder| {
            let hub = context.app_handle().state::<Arc<Hub>>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let range = request.headers().get(header::RANGE).and_then(|range| range.to_str().ok());
                responder.respond(hub.shelf.serve(request.uri().path().trim_start_matches('/'), range));
            });
        })
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let workspace = data.join("workspace");
            let images = data.join("images");
            fs::create_dir_all(&workspace)?;
            fs::create_dir_all(&images)?;
            let store = Store::open(&data.join("clankergui.db"))?;
            let hub = Hub::new(store, ProviderRegistry::new(), workspace, images);
            accounts::prepare(&data);
            keeper::prepare(&data, &app.path().app_local_data_dir()?, &app.config().identifier)?;
            let version = app.package_info().version.to_string();
            tauri::async_runtime::block_on(hub.pick_up(&version));
            let styles = Styles::new(data.join("styles"));
            let handle = app.handle().clone();
            let remote = Remote::new(hub.clone(), styles.clone(), Box::new(move |path| asset(&handle, path)), Arc::new(Updater(app.handle().clone())));
            let shared = hub.clone();
            // Being out of reach is shown in Settings; it should not hold up the app.
            tauri::async_runtime::spawn(async move { shared.follow_remote_setting().await });
            let overnight = Overnight::open(hub.clone(), &data)?;
            let _ = hub.overnight.set(overnight.clone());
            tauri::async_runtime::spawn(overnight.run());
            let shared = hub.clone();
            thread::spawn(move || {
                let mut finder = Finder::new();
                loop {
                    if let Err(error) = shared.follow_past(finder.find()) {
                        eprintln!("Could not bring in chats from Claude Code: {error}");
                    }
                    thread::sleep(LOOK_EVERY);
                }
            });
            tauri::async_runtime::spawn(hub.clone().watch_cloud());
            app.manage(hub);
            app.manage(styles);
            app.manage(remote.clone());
            tauri::async_runtime::spawn(async move { remote.apply().await });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            connect,
            provider_status,
            provider_catalog,
            accounts,
            account_add,
            account_sign_in,
            account_remove,
            get_conversation,
            look_in_cloud,
            fetch_files,
            file_places,
            send_message,
            edit_message,
            remove_queued,
            send_now,
            stop_message,
            stop_job,
            answer_permission,
            set_chat_options,
            rename_conversation,
            delete_conversation,
            save_settings,
            save_image,
            save_file,
            copied_files,
            media,
            media_file,
            pin_conversation,
            arrange,
            archive_conversation,
            set_chat_icon,
            read_text_file,
            set_preview,
            styles,
            set_remote_control,
            follow_remote_setting,
            usage,
            overnight_start,
            overnight_end,
            morning_reports,
            remote_status,
            remote_enable,
            remote_pair,
            remote_revoke,
            update_check,
            update_install,
        ])
        .build(tauri::generate_context!())
        .expect("failed to start ClankerGUI")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Arc<Hub>>().save_running();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phones_get_only_files_of_the_app() {
        assert_eq!(asset_path("/"), Some("index.html"));
        assert_eq!(asset_path("/chats/1"), Some("index.html"));
        assert_eq!(asset_path("/assets/a.js"), Some("assets/a.js"));
        for outside in ["/../Cargo.toml", "/assets/..\\..\\Cargo.toml", "/C:/Windows/win.ini", "//server/share/a.txt/../b"] {
            assert_eq!(asset_path(outside), None, "{outside}");
        }
    }
}
