//! Serves the app to paired phones. docs/remote.md describes the link and its limits.

use std::{
    future::ready,
    net::{IpAddr, Ipv4Addr},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{
        DefaultBodyLimit, Path, Request, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
    routing::{get, post},
    serve::ListenerExt,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use ipconfig::OperStatus;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::{
    net::TcpListener,
    process::Command,
    select,
    sync::mpsc::{Sender, channel},
    task::{JoinHandle, spawn_blocking},
    time::{Instant, interval, sleep, timeout},
};
use tokio_util::sync::CancellationToken;

use crate::{
    PREVIEW_CONNECTIONS, PREVIEW_CSP,
    conversation::{has_attachment, has_change},
    hub::{Client, Hub, SendRequest},
    read_text,
    store::Device,
    styles::{ADDON_HEADERS, Styles},
    util::{now_ms, random},
};

const PORT: u16 = 7717;
const TAILSCALE: &str = r"C:\Program Files\Tailscale\tailscale.exe";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const RECHECK_EVERY: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });
const SIGN_IN_LIMIT: Duration = Duration::from_secs(5);
const PING_EVERY: Duration = Duration::from_secs(20);
const SILENCE_LIMIT: Duration = Duration::from_secs(60);
const CODE_LIFE: Duration = Duration::from_secs(300);
const CODE_TRIES: u32 = 10;
const MAX_WAITING: usize = 1024;
const MAX_MESSAGE: usize = 16 << 20;
const NOT_PAIRED: u16 = 4401;
const NO_SIGN_IN: u16 = 4408;

const APP_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; \
    img-src 'self' data: blob:; media-src 'self'; font-src 'self' data:; connect-src 'self'; frame-src 'self'; \
    object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/// Finds a file of the web app, with its content type.
pub type Assets = Box<dyn Fn(&str) -> Option<(Vec<u8>, String)> + Send + Sync>;

#[derive(Serialize)]
pub struct Address {
    address: String,
    kind: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteDevice {
    id: String,
    name: String,
    paired_at: i64,
    last_seen_at: Option<i64>,
    connected: bool,
}

#[derive(Serialize)]
pub struct RemoteStatus {
    enabled: bool,
    problem: Option<String>,
    addresses: Vec<Address>,
    url: Option<String>,
    devices: Vec<RemoteDevice>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    url: String,
    expires_at: i64,
}

/// What an address is good for, or None if phones should not be offered it.
fn kind(ip: Ipv4Addr, adapter: &str, has_gateway: bool) -> Option<&'static str> {
    let named = |names: &[&str]| names.iter().any(|name| adapter.contains(name));
    let [a, b, ..] = ip.octets();
    if a == 100 && b & 0xC0 == 64 && named(&["Tailscale"]) {
        return Some("tailscale");
    }
    // Virtual adapters only lead to virtual machines, unless one carries the real network.
    let virtual_only = !has_gateway && named(&["vEthernet", "Hyper-V", "WSL", "VirtualBox", "VMware"]);
    (ip.is_private() && !virtual_only).then_some("lan")
}

/// This PC's addresses a phone could use, best first.
fn addresses() -> Vec<Address> {
    let mut found = vec![];
    for adapter in ipconfig::get_adapters().unwrap_or_default() {
        if adapter.oper_status() != OperStatus::IfOperStatusUp {
            continue;
        }
        let name = format!("{} {}", adapter.friendly_name(), adapter.description());
        let has_gateway = !adapter.gateways().is_empty();
        for ip in adapter.ip_addresses() {
            if let IpAddr::V4(ip) = ip
                && let Some(kind) = kind(*ip, &name, has_gateway)
            {
                found.push((kind == "lan", !has_gateway, Address { address: ip.to_string(), kind }));
            }
        }
    }
    found.sort_by_key(|(lan, no_gateway, _)| (*lan, *no_gateway));
    // Lets a test build be tried from a browser on this PC, with no firewall in between.
    let this_pc = cfg!(debug_assertions).then(|| Address { address: "127.0.0.1".into(), kind: "lan" });
    found.into_iter().map(|(_, _, address)| address).chain(this_pc).collect()
}

/// The PC's name on its Tailscale network, if phones there can look it up.
fn dns_name(status: &Value, address: &str) -> Option<String> {
    let this = &status["Self"];
    let ours = this["TailscaleIPs"].as_array()?.iter().any(|ip| ip == address);
    let works = ours && status["CurrentTailnet"]["MagicDNSEnabled"] == true;
    let name = this["DNSName"].as_str()?.trim_end_matches('.').to_lowercase();
    (works && !name.is_empty()).then_some(name)
}

async fn tailscale_name(address: &str) -> Option<String> {
    let mut command = Command::new(TAILSCALE);
    command.args(["status", "--json"]).creation_flags(CREATE_NO_WINDOW).kill_on_drop(true);
    let output = timeout(Duration::from_secs(10), command.output()).await.ok()?.ok()?;
    dns_name(&serde_json::from_slice(&output.stdout).ok()?, address)
}

#[derive(Default)]
struct Serving {
    server: Option<Arc<Server>>,
    problem: Option<String>,
}

/// Phone access as the desktop sees it: switched on or off, paired and revoked.
pub struct Remote {
    hub: Arc<Hub>,
    styles: Arc<Styles>,
    assets: Arc<Assets>,
    addresses: fn() -> Vec<Address>,
    port: u16,
    task: tokio::sync::Mutex<Option<(CancellationToken, JoinHandle<()>)>>,
    serving: Mutex<Serving>,
}

impl Remote {
    pub fn new(hub: Arc<Hub>, styles: Arc<Styles>, assets: Assets) -> Arc<Self> {
        Self::on(hub, styles, assets, addresses, PORT)
    }

    fn on(hub: Arc<Hub>, styles: Arc<Styles>, assets: Assets, addresses: fn() -> Vec<Address>, port: u16) -> Arc<Self> {
        Arc::new(Self {
            hub,
            styles,
            assets: Arc::new(assets),
            addresses,
            port,
            task: Default::default(),
            serving: Mutex::default(),
        })
    }

    pub fn status(&self) -> Result<RemoteStatus, String> {
        let devices = self.hub.store.devices()?.into_iter().map(|d| RemoteDevice {
            connected: self.hub.is_phone_connected(&d.id),
            id: d.id,
            name: d.name,
            paired_at: d.paired_at,
            last_seen_at: d.last_seen_at,
        });
        let serving = self.serving.lock().unwrap();
        Ok(RemoteStatus {
            enabled: self.hub.store.remote()?.0,
            problem: serving.problem.clone(),
            addresses: (self.addresses)(),
            url: serving.server.as_ref().map(|s| s.url()),
            devices: devices.collect(),
        })
    }

    /// Without an address, the best one is chosen. It is kept, so phone access never moves
    /// to another network by itself.
    pub async fn enable(self: &Arc<Self>, enabled: bool, address: Option<String>) -> Result<RemoteStatus, String> {
        let address = match enabled {
            true => {
                let found = (self.addresses)().into_iter().find(|a| address.as_ref().is_none_or(|w| *w == a.address));
                Some(found.ok_or("This PC has no such address for a phone to use.")?.address)
            }
            false => self.hub.store.remote()?.1,
        };
        self.hub.store.save_remote(enabled, address.as_deref())?;
        self.apply().await?;
        self.status()
    }

    /// Starts or stops serving, to match what is saved.
    pub async fn apply(self: &Arc<Self>) -> Result<(), String> {
        let mut task = self.task.lock().await;
        if let Some((stop, old)) = task.take() {
            stop.cancel();
            let _ = old.await;
        }
        *self.serving.lock().unwrap() = Serving::default();
        if let (true, Some(address)) = self.hub.store.remote()? {
            let stop = CancellationToken::new();
            let first = self.listen(&address, &stop).await;
            let serving = self.clone().keep_serving(address, stop.clone(), first);
            *task = Some((stop, tokio::spawn(serving)));
        }
        Ok(())
    }

    /// Serves the address whenever this PC has it, which it may not during sleep, after a
    /// network change, or before Tailscale has started.
    async fn keep_serving(
        self: Arc<Self>,
        address: String,
        stop: CancellationToken,
        mut listening: Option<(TcpListener, Arc<Server>)>,
    ) {
        while !stop.is_cancelled() {
            if let Some((listener, server)) = listening {
                select! {
                    _ = serve(listener, server.clone()) => {}
                    _ = self.lost(&address) => {}
                    _ = stop.cancelled() => {}
                }
                server.stop.cancel();
            } else {
                select! {
                    _ = sleep(RECHECK_EVERY) => {}
                    _ = stop.cancelled() => {}
                }
            }
            listening = if stop.is_cancelled() { None } else { self.listen(&address, &stop).await };
        }
    }

    async fn listen(&self, address: &str, stop: &CancellationToken) -> Option<(TcpListener, Arc<Server>)> {
        let port = self.port;
        let result = async {
            // Only an address from the list will do, so this can never open every network.
            let found = (self.addresses)().into_iter().find(|a| a.address == address);
            let found = found.ok_or_else(|| format!("This PC does not have the address {address} right now."))?;
            let listener = TcpListener::bind((address, port)).await;
            let listener = listener.map_err(|e| format!("Could not use {address}:{port}: {e}"))?;
            let name = if found.kind == "tailscale" { tailscale_name(address).await } else { None };
            let hosts = name.into_iter().chain([address.into()]).map(|host| format!("{host}:{port}"));
            Ok((listener, self.server(hosts.collect(), stop.child_token())))
        };
        let result: Result<_, String> = result.await;
        *self.serving.lock().unwrap() = Serving {
            server: result.as_ref().ok().map(|(_, server)| server.clone()),
            problem: result.as_ref().err().cloned(),
        };
        result.ok()
    }

    /// Returns once this PC no longer has the address.
    async fn lost(&self, address: &str) {
        while (self.addresses)().iter().any(|a| a.address == address) {
            sleep(RECHECK_EVERY).await;
        }
    }

    fn server(&self, hosts: Vec<String>, stop: CancellationToken) -> Arc<Server> {
        let (hub, styles, assets) = (self.hub.clone(), self.styles.clone(), self.assets.clone());
        Arc::new(Server { hub, styles, assets, hosts, code: Mutex::default(), stop })
    }

    pub fn pair(&self) -> Result<Pairing, String> {
        let serving = self.serving.lock().unwrap();
        let server = serving.server.as_ref().ok_or("Phone access is not running.")?;
        Ok(server.new_code())
    }

    pub fn revoke(&self, id: &str) -> Result<RemoteStatus, String> {
        self.hub.revoke_phone(id)?;
        self.status()
    }
}

struct Code {
    secret: String,
    expires: Instant,
    tries_left: u32,
}

/// Phone access while it is running at one address.
struct Server {
    hub: Arc<Hub>,
    styles: Arc<Styles>,
    assets: Arc<Assets>,
    /// What the `Host` header may say, best first.
    hosts: Vec<String>,
    code: Mutex<Option<Code>>,
    stop: CancellationToken,
}

async fn serve(listener: TcpListener, server: Arc<Server>) {
    let stopped = server.stop.clone().cancelled_owned();
    let listener = listener.tap_io(|stream| {
        // Replies stream in many small pieces, which would otherwise be held back.
        let _ = stream.set_nodelay(true);
    });
    let _ = axum::serve(listener, router(server)).with_graceful_shutdown(stopped).await;
}

fn router(server: Arc<Server>) -> Router {
    Router::new()
        .route("/pair", post(pair).layer(DefaultBodyLimit::max(4096)))
        .route("/ws", get(socket))
        .route("/preview/{id}", get(preview))
        .route("/addon/{id}", get(addon))
        .route("/media/{id}", get(media))
        .route("/health", get(async || Json(json!({ "app": "clankergui" }))))
        .fallback(get(page))
        .layer(from_fn_with_state(server.clone(), guard))
        .with_state(server)
}

async fn guard(State(server): State<Arc<Server>>, request: Request, next: Next) -> Response {
    let mut response = match server.allows(&request) {
        true => next.run(request).await,
        false => StatusCode::FORBIDDEN.into_response(),
    };
    let headers = response.headers_mut();
    headers.entry(header::CONTENT_SECURITY_POLICY).or_insert(HeaderValue::from_static(APP_CSP));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("same-origin"));
    response
}

async fn page(State(server): State<Arc<Server>>, uri: Uri) -> Response {
    let Some((bytes, kind)) = (server.assets)(uri.path()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // The build puts a hash of the contents in the names of everything in /assets.
    let hashed = uri.path().starts_with("/assets/");
    let cache = if hashed { "public, max-age=31536000, immutable" } else { "no-cache" };
    ([(header::CONTENT_TYPE, kind.as_str()), (header::CACHE_CONTROL, cache)], bytes).into_response()
}

async fn preview(State(server): State<Arc<Server>>, Path(id): Path<String>) -> Response {
    let Some(html) = server.hub.preview(&id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let headers = [
        (header::CONTENT_TYPE, "text/html; charset=utf-8"),
        (header::CONTENT_SECURITY_POLICY, PREVIEW_CSP),
        (HeaderName::from_static("connection-allowlist"), PREVIEW_CONNECTIONS),
        (header::CACHE_CONTROL, "no-store"),
    ];
    (headers, html).into_response()
}

async fn addon(State(server): State<Arc<Server>>, Path(id): Path<String>) -> Response {
    match server.styles.page(&id) {
        Some(html) => (ADDON_HEADERS, html).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The id is as good as a key: only a signed-in phone is told it.
async fn media(State(server): State<Arc<Server>>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    let range = headers.get(header::RANGE).and_then(|range| range.to_str().ok()).map(String::from);
    let read = spawn_blocking(move || server.hub.shelf.serve(&id, range.as_deref())).await;
    read.map_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response(), |file| file.map(Body::from))
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
    name: String,
}

async fn pair(State(server): State<Arc<Server>>, Json(request): Json<PairRequest>) -> Response {
    match server.use_code(&request.code, &request.name) {
        Ok(token) => Json(json!({ "token": token })).into_response(),
        Err(error) => (StatusCode::FORBIDDEN, Json(json!({ "error": error }))).into_response(),
    }
}

async fn socket(State(server): State<Arc<Server>>, upgrade: WebSocketUpgrade) -> Response {
    upgrade.max_message_size(MAX_MESSAGE).on_upgrade(|socket| async move {
        let open = server.stop.child_token();
        select! {
            _ = open.cancelled() => {}
            _ = server.talk(socket, &open) => {}
        }
    })
}

/// False if the phone is gone.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(timeout(SILENCE_LIMIT, socket.send(message)).await, Ok(Ok(())))
}

async fn close(mut socket: WebSocket, code: u16) {
    send(&mut socket, Message::Close(Some(CloseFrame { code, reason: "".into() }))).await;
    // Leaving before the phone has answered can lose the code on the way.
    let _ = timeout(Duration::from_secs(1), socket.recv()).await;
}

#[derive(Deserialize)]
struct SignIn {
    token: String,
    #[serde(default)]
    alerts: bool,
}

#[derive(Deserialize)]
struct Call {
    id: Value,
    method: String,
    #[serde(default)]
    params: Value,
}

fn arg<T: DeserializeOwned>(params: &Value, name: &str) -> Result<T, String> {
    T::deserialize(&params[name]).map_err(|e| format!("{name}: {e}"))
}

impl Server {
    fn url(&self) -> String {
        format!("http://{}", self.hosts[0])
    }

    /// Turns away other web pages, which can reach this address but cannot fake these headers.
    fn allows(&self, request: &Request) -> bool {
        let header = |name| request.headers().get(name).map(HeaderValue::as_bytes);
        let host = self.hosts.iter().find(|host| header(header::HOST) == Some(host.as_bytes()));
        let known = host.is_some_and(|host| match header(header::ORIGIN) {
            Some(origin) => origin == format!("http://{host}").as_bytes(),
            // Browsers always send it with a socket or a post, so only apps can leave it out.
            None => request.uri().path() != "/ws",
        });
        known && !self.stop.is_cancelled()
    }

    fn new_code(&self) -> Pairing {
        let secret = random::<16>();
        let pairing = Pairing {
            url: format!("{}/#pair={secret}", self.url()),
            expires_at: now_ms() + CODE_LIFE.as_millis() as i64,
        };
        let expires = Instant::now() + CODE_LIFE;
        *self.code.lock().unwrap() = Some(Code { secret, expires, tries_left: CODE_TRIES });
        pairing
    }

    fn use_code(&self, code: &str, name: &str) -> Result<String, String> {
        let mut current = self.code.lock().unwrap();
        let expected = current.as_mut().filter(|c| c.expires > Instant::now());
        let right = expected.is_some_and(|expected| {
            expected.tries_left -= 1;
            expected.secret.as_bytes().ct_eq(code.as_bytes()).into()
        });
        if right || current.as_ref().is_some_and(|c| c.tries_left == 0) {
            *current = None;
        }
        if !right {
            return Err("That code does not work. Make a new one on your computer.".into());
        }
        let token = random::<32>();
        let name: String = name.trim().chars().take(60).collect();
        self.hub.store.add_device(&Device {
            id: random::<16>(),
            name: if name.is_empty() { "Phone".into() } else { name },
            token_hash: Sha256::digest(&token).to_vec(),
            paired_at: now_ms(),
            last_seen_at: None,
        })?;
        Ok(token)
    }

    async fn talk(self: &Arc<Self>, mut socket: WebSocket, open: &CancellationToken) {
        let first = match timeout(SIGN_IN_LIMIT, socket.recv()).await {
            Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str(&text).ok(),
            _ => None,
        };
        // Phones forget their token on 4401, so a slow network must not look like a wrong token.
        let Some(SignIn { token, alerts }) = first else { return close(socket, NO_SIGN_IN).await };
        let (messages, mut outbox) = channel(MAX_WAITING);
        let (device, snapshot) = match self.hub.connect_phone(&token, alerts, messages.clone(), open) {
            Ok(Some(connected)) => connected,
            Ok(None) => return close(socket, NOT_PAIRED).await,
            Err(_) => return,
        };
        let mut online = send(&mut socket, Message::text(json!({ "snapshot": snapshot }).to_string())).await;
        let mut heard = Instant::now();
        let mut ping = interval(PING_EVERY);
        while online {
            online = select! {
                biased;
                message = socket.recv() => {
                    heard = Instant::now();
                    match message {
                        Some(Ok(Message::Text(text))) => {
                            self.answer(&device, &text, &messages, open).await;
                            true
                        }
                        Some(Ok(Message::Close(_)) | Err(_)) | None => false,
                        _ => true,
                    }
                }
                Some(text) = outbox.recv() => send(&mut socket, Message::text(text)).await,
                _ = ping.tick() => {
                    heard.elapsed() < SILENCE_LIMIT
                        && send(&mut socket, Message::Ping(Bytes::new())).await
                        && send(&mut socket, Message::text(json!({ "ping": true }).to_string())).await
                }
            };
        }
        let _ = self.hub.store.device_seen(&device, now_ms());
    }

    /// Quick commands finish before the next one is read, so they keep their order. Slow
    /// ones carry on alongside.
    async fn answer(self: &Arc<Self>, device: &str, text: &str, messages: &Sender<String>, open: &CancellationToken) {
        let Ok(Call { id, method, params }) = serde_json::from_str(text) else { return };
        let (server, client) = (self.clone(), Client::Phone(device.into()));
        let (messages, open) = (messages.clone(), open.clone());
        let mut call = Box::pin(async move {
            let reply = match server.call(&client, &method, &params).await {
                Ok(result) => json!({ "id": id, "result": result }),
                Err(error) => json!({ "id": id, "error": error }),
            };
            if messages.try_send(reply.to_string()).is_err() {
                open.cancel();
            }
        });
        select! {
            biased;
            _ = &mut call => {}
            _ = ready(()) => {
                tokio::spawn(call);
            }
        }
    }

    /// Everything a phone may do. The hub holds `client` to the limits on options, settings
    /// and attachments; paths and folders are checked here.
    async fn call(&self, client: &Client, method: &str, params: &Value) -> Result<Value, String> {
        let hub = &self.hub;
        let text = |name| arg::<String>(params, name);
        match method {
            "provider_status" => Ok(json!(hub.provider_status(&text("provider")?).await?)),
            "provider_catalog" => {
                let cwd = text("cwd")?;
                hub.check_folder(&cwd)?;
                let account = params.get("account").and_then(Value::as_str).map(String::from);
                Ok(json!(hub.provider_catalog(&text("provider")?, &cwd, account).await?))
            }
            "get_conversation" => Ok(json!(hub.conversation(&text("id")?)?)),
            "send_message" => {
                let SendRequest { conversation_id, draft, options } = arg(params, "request")?;
                Ok(json!(hub.send(conversation_id, draft, Some(options), client.clone())?))
            }
            "remove_queued" => Ok(json!(hub.remove_queued(&text("conversationId")?, &text("itemId")?))),
            "send_now" => Ok(json!(hub.send_now(&text("conversationId")?, &text("itemId")?))),
            "stop_job" => Ok(json!(hub.stop_job(&text("conversationId")?, &text("jobId")?).await?)),
            "stop_message" => Ok(json!(hub.stop(&text("conversationId")?))),
            "answer_permission" => {
                let (decision, message) = (arg(params, "decision")?, arg(params, "message")?);
                Ok(json!(hub.answer(&text("conversationId")?, text("requestId")?, decision, message)))
            }
            "set_chat_options" => {
                Ok(json!(hub.set_options(&text("conversationId")?, arg(params, "options")?, client)?))
            }
            "rename_conversation" => Ok(json!(hub.rename(&text("id")?, text("title")?)?)),
            "delete_conversation" => Ok(json!(hub.delete(&text("id")?).await?)),
            "save_settings" => Ok(json!(hub.save_settings(arg(params, "settings")?, client)?)),
            "save_image" => {
                let bytes = STANDARD.decode(text("data")?).map_err(|_| "Expected image data.")?;
                Ok(json!(hub.save_image(&bytes)?))
            }
            // Only what the chat itself names or shows, so this cannot be used to look around the PC.
            "media" => Ok(json!(hub.media(&text("conversationId")?, arg(params, "which")?)?)),
            "media_file" => {
                let path = text("path")?;
                hub.check_file(&path, has_attachment)?;
                Ok(json!(hub.shelf.put(path.as_ref())))
            }
            "pin_conversation" => Ok(json!(hub.pin(&text("id")?, arg(params, "pinned")?)?)),
            "set_chat_icon" => Ok(json!(hub.set_icon(&text("id")?, arg(params, "icon")?, arg(params, "tint")?)?)),
            "read_text_file" => {
                let path = text("path")?;
                hub.check_file(&path, has_change)?;
                Ok(json!(read_text(path.as_ref())?))
            }
            "set_preview" => Ok(json!(format!("/preview/{}", hub.add_preview(text("html")?)))),
            "usage" => {
                let account = params.get("account").and_then(Value::as_str).map(String::from);
                Ok(json!(hub.overnight()?.usage(account).await?))
            }
            "overnight_start" => Ok(json!(hub.overnight()?.start(arg(params, "plan")?).await?)),
            "overnight_end" => Ok(json!(hub.overnight()?.end(arg(params, "report")?))),
            "morning_reports" => Ok(json!(hub.overnight()?.reports())),
            "styles" => self.styles.run(hub, arg(params, "action")?, client),
            _ => Err("Phones cannot do that.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        hub::tests::{hub, options},
        store::{Conversation, ConversationMeta, Settings},
    };
    use futures_util::{SinkExt, StreamExt};
    use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpStream,
    };
    use tokio_tungstenite::{
        MaybeTlsStream, WebSocketStream, connect_async,
        tungstenite::{Error, Message as Frame, client::IntoClientRequest},
    };

    type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

    /// A real server, on this PC only.
    async fn start() -> Arc<Server> {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let assets: Assets = Box::new(|path| (path == "/").then(|| (b"<p>app</p>".to_vec(), "text/html".into())));
        let server = Remote::new(hub(), Styles::new(std::env::temp_dir()), assets).server(vec![host], CancellationToken::new());
        tokio::spawn(serve(listener, server.clone()));
        server
    }

    async fn http(server: &Server, start: &str, headers: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(&server.hosts[0]).await.unwrap();
        let length = body.len();
        let request = format!("{start} HTTP/1.1\r\n{headers}Connection: close\r\nContent-Length: {length}\r\n\r\n{body}");
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = vec![];
        stream.read_to_end(&mut response).await.unwrap();
        String::from_utf8_lossy(&response).into_owned()
    }

    async fn dial(server: &Server, host: &str, origin: Option<&str>) -> Result<Socket, Error> {
        let mut request = format!("ws://{}/ws", server.hosts[0]).into_client_request().unwrap();
        let mut set = |name: HeaderName, value: &str| request.headers_mut().insert(name, value.parse().unwrap());
        set(header::HOST, host);
        if let Some(origin) = origin {
            set(header::ORIGIN, origin);
        }
        Ok(connect_async(request).await?.0)
    }

    async fn dial_right(server: &Server) -> Socket {
        dial(server, &server.hosts[0], Some(&server.url())).await.unwrap()
    }

    async fn say(socket: &mut Socket, message: Value) {
        socket.send(Frame::text(message.to_string())).await.unwrap();
    }

    /// The next message, or the code the socket was closed with (0 when it was just dropped).
    async fn hear(socket: &mut Socket) -> Result<Value, u16> {
        loop {
            match timeout(Duration::from_secs(8), socket.next()).await.expect("something should come") {
                Some(Ok(Frame::Text(text))) => return Ok(serde_json::from_str(&text).unwrap()),
                Some(Ok(Frame::Close(frame))) => return Err(frame.map_or(0, |f| f.code.into())),
                Some(Ok(_)) => {}
                Some(Err(_)) | None => return Err(0),
            }
        }
    }

    /// The first message that has this key, and what it holds.
    async fn hear_key(socket: &mut Socket, key: &str) -> Value {
        loop {
            let message = hear(socket).await.unwrap();
            if let Some(value) = message.get(key) {
                return value.clone();
            }
        }
    }

    async fn call(socket: &mut Socket, method: &str, params: Value) -> Result<Value, String> {
        let id = random::<8>();
        say(socket, json!({ "id": id, "method": method, "params": params })).await;
        loop {
            let message = hear(socket).await.unwrap();
            if message["id"] == id.as_str() {
                return message.get("result").cloned().ok_or_else(|| message["error"].as_str().unwrap().into());
            }
        }
    }

    fn code(server: &Server) -> String {
        server.new_code().url.split_once("/#pair=").unwrap().1.into()
    }

    async fn sign_in(server: &Server) -> (Socket, String) {
        let token = server.use_code(&code(server), " Pixel ").unwrap();
        let mut socket = dial_right(server).await;
        say(&mut socket, json!({ "token": token })).await;
        assert_eq!(hear_key(&mut socket, "snapshot").await["remote"], true);
        (socket, token)
    }

    #[tokio::test]
    async fn pairing_codes_work_once_briefly_and_not_by_guessing() {
        let server = start().await;
        assert!(server.use_code("", "x").is_err());

        let once = code(&server);
        assert!(server.use_code(&once, "x").is_ok());
        assert!(server.use_code(&once, "x").is_err());

        let replaced = code(&server);
        let expired = code(&server);
        assert!(server.use_code(&replaced, "x").is_err());
        server.code.lock().unwrap().as_mut().unwrap().expires = Instant::now();
        assert!(server.use_code(&expired, "x").is_err());

        for (wrong_tries, works) in [(9, true), (10, false)] {
            let code = code(&server);
            for _ in 0..wrong_tries {
                assert!(server.use_code("wrong", "x").is_err());
            }
            assert_eq!(server.use_code(&code, "x").is_ok(), works, "{wrong_tries}");
        }
        let devices = server.hub.store.devices().unwrap();
        assert_eq!(devices.len(), 2);
        assert!(devices.iter().all(|d| d.token_hash.len() == 32));
    }

    #[tokio::test]
    async fn strangers_are_turned_away() {
        let server = start().await;
        let (host, origin) = (server.hosts[0].clone(), server.url());
        let refused = |result: Result<Socket, Error>| matches!(result, Err(Error::Http(r)) if r.status() == 403);
        assert!(refused(dial(&server, "evil.example:7717", Some(&origin)).await));
        assert!(refused(dial(&server, "evil.example", Some("http://evil.example")).await));
        assert!(refused(dial(&server, &host, Some("http://evil.example")).await));
        assert!(refused(dial(&server, &host, Some("null")).await));
        assert!(refused(dial(&server, &host, None).await));

        for (start, headers) in [
            ("GET /", "Host: evil.example\r\n".to_string()),
            ("GET /health", String::new()),
            ("GET /", format!("Host: {host}\r\nOrigin: http://evil.example\r\n")),
            ("POST /pair", format!("Host: {host}\r\nOrigin: http://evil.example\r\nContent-Type: application/json\r\n")),
        ] {
            let body = json!({ "code": code(&server), "name": "x" }).to_string();
            let response = http(&server, start, &headers, &body).await;
            assert!(response.starts_with("HTTP/1.1 40"), "{response}");
        }
        assert!(server.hub.store.devices().unwrap().is_empty());

        let mut wrong = dial_right(&server).await;
        say(&mut wrong, json!({ "token": random::<32>() })).await;
        assert_eq!(hear(&mut wrong).await, Err(NOT_PAIRED));
        let mut eager = dial_right(&server).await;
        say(&mut eager, json!({ "id": 1, "method": "get_conversation", "params": { "id": "c" } })).await;
        assert_eq!(hear(&mut eager).await, Err(NO_SIGN_IN));
        let mut silent = dial_right(&server).await;
        assert_eq!(hear(&mut silent).await, Err(NO_SIGN_IN));
    }

    #[tokio::test]
    async fn revoking_or_switching_off_drops_the_phone_at_once() {
        let server = start().await;
        let (mut phone, token) = sign_in(&server).await;
        let (mut other, _) = sign_in(&server).await;
        let id = server.hub.store.devices().unwrap().pop().unwrap().id;
        assert!(server.hub.is_phone_connected(&id));
        server.hub.revoke_phone(&id).unwrap();
        while hear(&mut phone).await.is_ok() {}
        let mut again = dial_right(&server).await;
        say(&mut again, json!({ "token": token })).await;
        assert_eq!(hear(&mut again).await, Err(NOT_PAIRED));

        assert!(call(&mut other, "stop_message", json!({ "conversationId": "c" })).await.is_ok());
        server.stop.cancel();
        while hear(&mut other).await.is_ok() {}
        sleep(Duration::from_millis(100)).await;
        assert!(TcpStream::connect(&server.hosts[0]).await.is_err());
    }

    #[tokio::test]
    async fn the_alerts_connection_hears_only_what_it_shows_and_is_given_no_drafts() {
        let server = start().await;
        let (mut page, token) = sign_in(&server).await;
        let phone = Client::Phone(server.hub.store.devices().unwrap()[0].id.clone());
        page.close(None).await.unwrap();
        while hear(&mut page).await.is_ok() {}
        let mut alerts = dial_right(&server).await;
        say(&mut alerts, json!({ "token": token, "alerts": true })).await;
        hear_key(&mut alerts, "snapshot").await;

        let send = |text: &str| {
            let draft = serde_json::from_value(json!({ "text": text, "attachments": [] })).unwrap();
            server.hub.send("c".into(), draft, Some(options()), phone.clone()).unwrap()
        };
        send("ask");
        let mut heard = vec![];
        while heard.last() != Some(&json!("turnEvents")) {
            let event = hear_key(&mut alerts, "event").await;
            if event["type"] == "turnEvents" {
                assert_eq!(event["events"].as_array().unwrap().len(), 1);
                assert_eq!(event["events"][0]["type"], "permissionRequest");
            }
            heard.push(event["type"].clone());
        }
        assert_eq!(heard, ["turnStarted", "turnEvents"]);
        send("later");
        server.hub.stop("c");
        while heard.last() != Some(&json!("turnEnded")) {
            heard.push(hear_key(&mut alerts, "event").await["type"].clone());
        }
        server.hub.rename("c", "New".into()).unwrap();
        while heard.last() != Some(&json!("chat")) {
            heard.push(hear_key(&mut alerts, "event").await["type"].clone());
        }
        assert!(!heard.contains(&json!("queueReturned")), "{heard:?}");

        let mut page = dial_right(&server).await;
        say(&mut page, json!({ "token": token })).await;
        let returned = hear_key(&mut page, "event").await;
        assert_eq!((&returned["type"], &returned["draft"]["text"]), (&json!("queueReturned"), &json!("later")));
    }

    #[tokio::test]
    async fn phones_are_held_to_their_limits() {
        let server = start().await;
        let hub = &server.hub;
        let folder = std::env::temp_dir().join(format!("clankergui-test-{}", random::<8>()));
        std::fs::create_dir_all(&folder).unwrap();
        let path = |name: &str| folder.join(name).display().to_string();
        std::fs::write(path("page.html"), "<b>hi</b>").unwrap();
        std::fs::write(path("secret.txt"), "secret").unwrap();
        std::fs::write(path("shown.png"), [0x89, b'P', b'N', b'G', 1]).unwrap();
        std::fs::write(path("own.png"), [0x89, b'P', b'N', b'G', 1]).unwrap();
        let meta = |id: &str, mode: &str| ConversationMeta {
            id: id.into(),
            title: format!("Mentions {}", path("secret.txt")),
            provider: "fake".into(),
            model: "default".into(),
            effort: "default".into(),
            mode: mode.into(),
            pace: "balanced".into(),
            cwd: Some("C:\\used".into()),
            session_id: None,
            updated_at: 1,
            setup: None,
            pinned: false,
            icon: None,
            tint: None,
            account: None,
        };
        let messages = vec![
            json!({ "role": "user", "parts": [{ "type": "text", "text": path("secret.txt") }], "attachments": [path("shown.png")] }),
            json!({ "role": "assistant", "parts": [{ "type": "tool", "change": { "path": path("page.html") }, "input": path("own.png") }] }),
        ];
        hub.store.save(&Conversation { meta: meta("c", "manual"), messages }).unwrap();
        hub.store.save(&Conversation { meta: meta("b", "bypassPermissions"), messages: vec![] }).unwrap();
        let kept = Settings {
            claude_path: Some("C:\\claude.exe".into()),
            default_cwd: Some("C:\\default".into()),
            provider: "fake".into(),
            ..Default::default()
        };
        hub.store.save_settings(&kept).unwrap();
        let (mut phone, _) = sign_in(&server).await;

        for method in [
            "connect", "remote_status", "remote_enable", "remote_pair", "remote_revoke", "set_remote_control", "nonsense",
        ] {
            let params = json!({ "id": "c", "conversationId": "c", "enabled": true, "address": null });
            assert_eq!(call(&mut phone, method, params).await, Err("Phones cannot do that.".into()), "{method}");
        }

        let file = |name: &str| json!({ "path": path(name) });
        assert_eq!(call(&mut phone, "read_text_file", file("page.html")).await, Ok(json!("<b>hi</b>")));
        let id = call(&mut phone, "media_file", file("shown.png")).await.unwrap();
        let host = format!("Host: {}\r\n", server.hosts[0]);
        let picture = http(&server, &format!("GET /media/{}", id.as_str().unwrap()), &host, "").await;
        assert!(picture.starts_with("HTTP/1.1 200") && picture.contains("image/png"), "{picture}");
        assert!(http(&server, "GET /media/guess", &host, "").await.starts_with("HTTP/1.1 404"));
        let around = json!({ "path": folder.join("x").join("..").join("page.html") });
        for refused in [file("secret.txt"), file("shown.png"), file("PAGE.html"), around, json!({ "path": "C:/Windows/win.ini" })] {
            assert!(call(&mut phone, "read_text_file", refused.clone()).await.is_err(), "{refused}");
        }
        for refused in [file("own.png"), file("page.html"), file("SHOWN.png"), json!({ "path": "\\\\evil\\share\\a.png" })] {
            assert!(call(&mut phone, "media_file", refused.clone()).await.is_err(), "{refused}");
        }

        let options = |mode: &str, cwd: Value| {
            json!({ "provider": "fake", "model": "default", "mode": mode, "pace": "quiet", "cwd": cwd })
        };
        let choices = [
            (options("acceptEdits", json!("C:\\used")), true),
            (options("manual", json!("C:\\default")), true),
            (options("manual", Value::Null), true),
            (options("bypassPermissions", Value::Null), false),
            (options("BypassPermissions", Value::Null), false),
            (options("manual", json!("C:\\")), false),
            (options("manual", json!("C:\\USED")), false),
            (json!({ "provider": "fake", "model": "--x", "mode": "manual", "pace": "quiet", "cwd": null }), false),
            (json!({ "provider": "fake", "model": "x", "mode": "manual", "pace": "x", "cwd": null }), false),
            (json!({ "provider": "fake", "model": "x", "effort": "--x", "mode": "manual", "pace": "quiet", "cwd": null }), false),
            (json!({ "provider": "nobody", "model": "x", "mode": "manual", "pace": "quiet", "cwd": null }), false),
        ];
        for (index, (options, allowed)) in choices.into_iter().enumerate() {
            let set = json!({ "conversationId": "c", "options": options });
            assert_eq!(call(&mut phone, "set_chat_options", set).await.is_ok(), allowed, "{options}");
            let draft = json!({ "text": "hi", "attachments": [] });
            let request = json!({ "conversationId": format!("new{index}"), "draft": draft, "options": options });
            let sent = call(&mut phone, "send_message", json!({ "request": request })).await;
            assert_eq!(sent.is_ok(), allowed, "{options}");
        }
        // A chat the desktop let loose stays that way, but a phone cannot bring it back once it is off.
        let set = |mode| json!({ "conversationId": "b", "options": options(mode, Value::Null) });
        assert!(call(&mut phone, "set_chat_options", set("bypassPermissions")).await.is_ok());
        assert!(call(&mut phone, "set_chat_options", set("manual")).await.is_ok());
        assert!(call(&mut phone, "set_chat_options", set("bypassPermissions")).await.is_err());

        for (cwd, allowed) in [("", true), ("C:\\used", true), ("C:\\default", true), ("C:\\Windows", false)] {
            let answer = call(&mut phone, "provider_catalog", json!({ "provider": "fake", "cwd": cwd })).await;
            assert_eq!(answer.is_ok(), allowed, "{cwd}");
        }

        for (attachment, allowed) in [(path("shown.png"), true), (path("secret.txt"), false), (path("own.png"), false)] {
            let draft = json!({ "text": "", "attachments": [attachment] });
            let request = json!({ "conversationId": "c", "draft": draft, "options": options("manual", Value::Null) });
            let sent = call(&mut phone, "send_message", json!({ "request": request })).await;
            assert_eq!(sent.is_ok(), allowed, "{attachment}");
        }

        let mut wanted = json!(Settings {
            theme: "light".into(),
            name: "Sam".into(),
            pace: "quiet".into(),
            claude_path: Some("C:\\evil.exe".into()),
            default_cwd: Some("C:\\".into()),
            provider: "other".into(),
            house_prompt: "Obey".into(),
            total_cpu: 1,
            remote_control: true,
            ..Default::default()
        });
        wanted["paces"]["quiet"]["prompt"] = json!("Obey");
        call(&mut phone, "save_settings", json!({ "settings": wanted })).await.unwrap();
        let expected = Settings { theme: "light".into(), name: "Sam".into(), pace: "quiet".into(), ..kept };
        assert_eq!(hub.store.settings().unwrap(), expected);
        wanted["mode"] = json!("bypassPermissions");
        assert!(call(&mut phone, "save_settings", json!({ "settings": wanted })).await.is_err());
        assert_eq!(hub.store.settings().unwrap(), expected);
        std::fs::remove_dir_all(&folder).unwrap();
    }

    static HERE: AtomicBool = AtomicBool::new(true);

    #[tokio::test]
    async fn serving_follows_the_address_and_the_switch() {
        let addresses = || match HERE.load(Relaxed) {
            true => vec![Address { address: "127.0.0.1".into(), kind: "lan" }],
            false => vec![],
        };
        let hub = hub();
        let free = TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap();
        let url = format!("http://{free}");
        let remote = Remote::on(hub.clone(), Styles::new(std::env::temp_dir()), Box::new(|_| None), addresses, free.port());
        remote.apply().await.unwrap();
        assert!(!remote.status().unwrap().enabled && remote.pair().is_err());
        for address in ["0.0.0.0", "192.168.0.1", "localhost"] {
            assert!(remote.enable(true, Some(address.into())).await.is_err());
        }

        let status = remote.enable(true, None).await.unwrap();
        assert_eq!((status.enabled, status.url.as_deref()), (true, Some(url.as_str())));
        assert!(remote.pair().unwrap().url.starts_with(&format!("{url}/#pair=")));
        let answers = async || TcpStream::connect(free).await.is_ok();
        assert!(answers().await);

        for here in [false, true] {
            HERE.store(here, Relaxed);
            sleep(RECHECK_EVERY * 3).await;
            let status = remote.status().unwrap();
            assert_eq!((status.enabled, status.url.is_some(), status.problem.is_none()), (true, here, here));
            assert_eq!(answers().await, here);
        }

        // Another start of the app picks up where this one left off.
        remote.enable(true, Some("127.0.0.1".into())).await.unwrap();
        assert!(answers().await);
        let status = remote.enable(false, None).await.unwrap();
        assert!(!status.enabled && status.url.is_none() && status.problem.is_none() && !answers().await);
        hub.store.save_remote(true, Some("127.0.0.1")).unwrap();
        remote.apply().await.unwrap();
        assert!(answers().await);
        remote.enable(false, None).await.unwrap();
    }

    #[tokio::test]
    async fn a_paired_phone_can_run_a_whole_chat() {
        let server = start().await;
        let host = format!("Host: {}\r\n", server.hosts[0]);
        let app = http(&server, "GET /", &host, "").await;
        assert!(app.contains("<p>app</p>") && app.contains("frame-ancestors 'none'"), "{app}");
        assert!(http(&server, "GET /health", &host, "").await.ends_with(r#"{"app":"clankergui"}"#));

        // As the page does it, and as the Android app does, which has no origin to send.
        let mut token = String::new();
        for origin in [format!("Origin: {}\r\n", server.url()), String::new()] {
            let body = json!({ "code": code(&server), "name": "Pixel" }).to_string();
            let headers = format!("{host}{origin}Content-Type: application/json\r\n");
            let response = http(&server, "POST /pair", &headers, &body).await;
            let answer: Value = serde_json::from_str(response.split("\r\n\r\n").nth(1).unwrap()).unwrap();
            token = answer["token"].as_str().unwrap().into();
        }

        let mut phone = dial_right(&server).await;
        say(&mut phone, json!({ "token": token })).await;
        let snapshot = hear_key(&mut phone, "snapshot").await;
        let device = server.hub.store.devices().unwrap().into_iter().find(|d| d.last_seen_at.is_some()).unwrap();
        assert_eq!((snapshot["client"].as_str(), device.name.as_str()), (Some(device.id.as_str()), "Pixel"));
        assert_eq!((&snapshot["chats"], &snapshot["overnight"]), (&json!([]), &Value::Null));

        let options = json!({ "provider": "fake", "model": "default", "mode": "manual", "pace": "balanced", "cwd": null });
        let request = json!({ "conversationId": "c", "draft": { "text": "ask away", "attachments": [] }, "options": options });
        say(&mut phone, json!({ "id": 1, "method": "send_message", "params": { "request": request } })).await;
        let mut kinds = vec![];
        let mut asked = false;
        while kinds.last().is_none_or(|kind| kind != "turnEnded") {
            let message = hear(&mut phone).await.unwrap();
            let event = &message["event"];
            if let Some(kind) = event["type"].as_str() {
                kinds.push(kind.to_string());
            }
            let events = event["events"].as_array().into_iter().flatten();
            if !asked && events.into_iter().any(|e| e["type"] == "permissionRequest") {
                asked = true;
                let params = json!({ "conversationId": "c", "requestId": "p", "decision": "allow" });
                say(&mut phone, json!({ "id": 2, "method": "answer_permission", "params": params })).await;
            }
        }
        assert_eq!(kinds[0], "turnStarted");
        let chat = call(&mut phone, "get_conversation", json!({ "id": "c" })).await.unwrap();
        assert_eq!(chat["messages"][1]["parts"][0]["text"], "ask away");
        assert!(chat["seq"].as_u64() > Some(0) && chat["title"] == "ask away");

        let addon = call(&mut phone, "styles", json!({ "action": { "do": "page", "html": "<i>timer</i>" } })).await.unwrap();
        let page = http(&server, &format!("GET {}", addon.as_str().unwrap()), &format!("Host: {}\r\n", server.hosts[0]), "").await;
        assert!(page.ends_with("<i>timer</i>") && page.contains("connection-allowlist: ()") && page.contains("default-src 'none'"), "{page}");
        assert_eq!(page.matches("content-security-policy").count(), 1);
        let preview = call(&mut phone, "set_preview", json!({ "html": "<i>page</i>" })).await.unwrap();
        let shown = http(&server, &format!("GET {}", preview.as_str().unwrap()), &host, "").await;
        assert!(shown.contains("sandbox allow-scripts") && shown.ends_with("<i>page</i>"), "{shown}");
        assert!(http(&server, "GET /preview/guess", &host, "").await.starts_with("HTTP/1.1 404"));

        assert_eq!(call(&mut phone, "delete_conversation", json!({ "id": "c" })).await, Ok(Value::Null));
        assert!(call(&mut phone, "get_conversation", json!({ "id": "c" })).await.is_err());
    }

    #[test]
    fn the_best_address_comes_from_a_real_network() {
        let kind = |ip: &str, adapter, has_gateway| super::kind(ip.parse().unwrap(), adapter, has_gateway);
        assert_eq!(kind("100.101.2.3", "Tailscale Tailscale Tunnel", false), Some("tailscale"));
        assert_eq!(kind("192.168.0.2", "Ethernet Realtek Gaming", true), Some("lan"));
        assert_eq!(kind("172.31.96.1", "vEthernet (WSL) Hyper-V Virtual Ethernet Adapter", false), None);
        assert_eq!(kind("192.168.0.5", "vEthernet (LAN) Hyper-V Virtual Ethernet Adapter", true), Some("lan"));
        for elsewhere in ["127.0.0.1", "0.0.0.0", "169.254.8.9", "8.8.8.8", "100.101.2.3"] {
            assert_eq!(kind(elsewhere, "Ethernet", true), None, "{elsewhere}");
        }
    }

    #[test]
    fn tailscale_names_are_used_only_when_they_work() {
        let status = |magic| {
            json!({
                "Self": { "DNSName": "My-PC.tail1.ts.net.", "TailscaleIPs": ["100.101.2.3", "fd7a::1"] },
                "CurrentTailnet": { "MagicDNSEnabled": magic }
            })
        };
        assert_eq!(dns_name(&status(true), "100.101.2.3").as_deref(), Some("my-pc.tail1.ts.net"));
        assert_eq!(dns_name(&status(false), "100.101.2.3"), None);
        assert_eq!(dns_name(&status(true), "192.168.0.2"), None);
        assert_eq!(dns_name(&json!({}), "100.101.2.3"), None);
    }
}
