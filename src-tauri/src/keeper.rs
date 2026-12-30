//! Keeps a chat's Claude running in a small process of its own, so that updating, closing or
//! losing the app does not end it. The app talks to it through a pipe, and finds it again by
//! the plan it was started with.

use std::{
    env,
    ffi::OsStr,
    fs, io, mem,
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{self, Stdio},
    sync::{
        Arc, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use subtle::ConstantTimeEq;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader, Lines, ReadHalf, WriteHalf, split},
    net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions},
    process::Child,
    select,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    task::JoinSet,
    time::{Instant, interval, sleep, timeout},
};

use crate::{
    accounts,
    job::{self, Job, Limits},
    providers::claude_cli::{self, count_background},
    util::{now_ms, random},
};

const KEEP: &str = "--keep";
/// The installer ends processes of this name when the app is removed.
const KEEPER: &str = "clankergui-keeper.exe";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const START_LIMIT: Duration = Duration::from_secs(20);
/// For one that should already be there, on a PC that may be busy.
const FIND_LIMIT: Duration = Duration::from_secs(3);
const KEY_LIMIT: Duration = Duration::from_secs(5);
/// How long Claude is kept without the app: when nothing is going on, and since the last sign of
/// life when a reply or something in the background still is.
const IDLE_LIMIT: Duration = Duration::from_secs(600);
const WORK_LIMIT: Duration = Duration::from_secs(12 * 60 * 60);
/// With something scheduled there is little to hear until it is time, which can be once a week.
const SCHEDULE_LIMIT: Duration = Duration::from_secs(8 * 24 * 60 * 60);

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub enum Source {
    Out,
    Err,
    /// What the app said. It comes back too, so that a reply can be built again from the start.
    In,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Line {
    pub from: Source,
    pub text: String,
    /// Milliseconds since 1970.
    pub at: i64,
}

#[derive(Serialize, Deserialize)]
enum Order {
    Key(String),
    Say(String),
    Limit(Limits),
    /// What the app wants to know when it finds this again. `clear` forgets all lines so far.
    About { about: Value, clear: bool },
    End,
}

#[derive(Serialize, Deserialize, Clone)]
enum News {
    About(Value),
    Line(Line),
    Failed(String),
    Over,
}

/// What a keeper is started with. Its file stays for as long as the keeper runs.
#[derive(Serialize, Deserialize, Clone)]
struct Plan {
    exe: PathBuf,
    cwd: PathBuf,
    args: Vec<String>,
    /// Where the account's sign-in is, if it is not Claude Code's own.
    #[serde(default)]
    sign_in: Option<PathBuf>,
    limits: Limits,
    /// The name under which all keepers of this app share their cap on the processor.
    group: String,
    pipe: String,
    key: String,
}

struct Home {
    plans: PathBuf,
    /// A copy of the app, because the installer has to be able to replace the app itself.
    exe: Option<PathBuf>,
    group: String,
}

static HOME: OnceLock<Home> = OnceLock::new();

/// Call once as the app starts, before any chat.
pub fn prepare(data: &Path, local: &Path, name: &str) -> io::Result<()> {
    let plans = data.join("keepers");
    fs::create_dir_all(&plans)?;
    let group = format!("Local\\{name}");
    job::share(&group);
    let _ = HOME.set(Home { plans, exe: own_copy(&local.join("keeper")).ok(), group });
    Ok(())
}

fn own_copy(folder: &Path) -> io::Result<PathBuf> {
    let app = env::current_exe()?;
    let file = fs::metadata(&app)?;
    let changed = file.modified()?.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let tag = format!("{}-{changed}", file.len());
    for old in fs::read_dir(folder).into_iter().flatten().flatten().filter(|old| *old.file_name() != *tag) {
        // One that still keeps a chat is in use, so Windows leaves it alone.
        let _ = fs::remove_dir_all(old.path());
    }
    let copy = folder.join(&tag).join(KEEPER);
    if !copy.is_file() {
        fs::create_dir_all(folder.join(&tag))?;
        let part = copy.with_extension("part");
        fs::copy(&app, &part)?;
        fs::rename(part, &copy)?;
    }
    Ok(copy)
}

/// The app's end of a keeper.
pub struct Kept {
    orders: UnboundedSender<Order>,
    open: Arc<AtomicBool>,
}

impl Kept {
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::Relaxed)
    }

    pub fn say(&self, line: String) -> Result<(), String> {
        if !self.is_open() || self.orders.send(Order::Say(line)).is_err() {
            return Err("Lost the connection to claude.".into());
        }
        Ok(())
    }

    pub fn limit(&self, limits: Limits) {
        let _ = self.orders.send(Order::Limit(limits));
    }

    pub fn about(&self, about: Value, clear: bool) {
        let _ = self.orders.send(Order::About { about, clear });
    }

    /// Ends Claude and everything it started. Only letting go leaves them running.
    pub fn end(&self) {
        let _ = self.orders.send(Order::End);
    }
}

/// A connection, everything said since the lines were last cleared, and what the app noted.
pub type Found = (Arc<Kept>, UnboundedReceiver<Line>, Value);

pub async fn start(
    exe: &Path,
    cwd: &Path,
    args: Vec<String>,
    sign_in: Option<PathBuf>,
    limits: Limits,
) -> Result<Found, String> {
    let home = HOME.get();
    let plan = Plan {
        exe: exe.into(),
        cwd: cwd.into(),
        args,
        sign_in,
        limits,
        group: home.map(|home| home.group.clone()).unwrap_or_default(),
        pipe: format!(r"\\.\pipe\clankergui-{}", random::<16>()),
        key: random::<32>(),
    };
    if home.is_none_or(|home| launch(home, &plan).is_err()) {
        // Then it lives inside the app, and ends with it.
        tokio::spawn(serve(plan.clone()));
    }
    connect(&plan, START_LIMIT, false).await
}

fn launch(home: &Home, plan: &Plan) -> io::Result<()> {
    let exe = home.exe.as_ref().ok_or(io::ErrorKind::NotFound)?;
    let file = home.plans.join(format!("{}.json", random::<16>()));
    fs::write(&file, serde_json::to_vec(plan)?)?;
    let started = process::Command::new(exe)
        .args([OsStr::new(KEEP), file.as_os_str()])
        // Not the app's own folder, which the installer has to be able to change.
        .current_dir(&home.plans)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    started.map(drop).inspect_err(|_| _ = fs::remove_file(&file))
}

/// Every keeper that is still there from before the app started.
pub async fn running() -> Vec<Found> {
    let mut found = vec![];
    let files = HOME.get().and_then(|home| fs::read_dir(&home.plans).ok()).into_iter().flatten().flatten();
    for file in files.map(|file| file.path()) {
        let connected = match read_plan(&file) {
            Some(plan) => connect(&plan, FIND_LIMIT, true).await.ok(),
            None => None,
        };
        match connected {
            Some(keeper) => found.push(keeper),
            // Left behind when Windows shut down.
            None => _ = fs::remove_file(&file),
        }
    }
    found
}

fn read_plan(file: &Path) -> Option<Plan> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// `known` is for a keeper that has been running for a while: without its pipe it is gone.
async fn connect(plan: &Plan, limit: Duration, known: bool) -> Result<Found, String> {
    let until = Instant::now() + limit;
    let pipe = loop {
        match ClientOptions::new().open(&plan.pipe) {
            Ok(pipe) => break pipe,
            Err(e) if Instant::now() > until || (known && e.kind() == io::ErrorKind::NotFound) => {
                return Err(format!("Could not reach what keeps this chat running: {e}"));
            }
            Err(_) => sleep(Duration::from_millis(15)).await,
        }
    };
    let (read, mut write) = split(pipe);
    let mut lines = BufReader::new(read).lines();
    let (orders, mut waiting) = unbounded_channel();
    let _ = orders.send(Order::Key(plan.key.clone()));
    let open = Arc::new(AtomicBool::new(true));
    let closed = open.clone();
    tokio::spawn(async move {
        while let Some(order) = waiting.recv().await {
            if write_line(&mut write, &order).await.is_err() {
                break;
            }
        }
        closed.store(false, Ordering::Relaxed);
    });
    let about = match timeout(START_LIMIT, read_line(&mut lines)).await {
        Ok(Some(News::About(about))) => about,
        Ok(Some(News::Failed(message))) => return Err(message),
        _ => return Err("What keeps this chat running did not answer.".into()),
    };
    let (sender, output) = unbounded_channel();
    let closed = open.clone();
    tokio::spawn(async move {
        while let Some(News::Line(line)) = read_line(&mut lines).await {
            if sender.send(line).is_err() {
                break;
            }
        }
        closed.store(false, Ordering::Relaxed);
    });
    Ok((Arc::new(Kept { orders, open }), output, about))
}

async fn read_line<T: DeserializeOwned>(lines: &mut Lines<BufReader<impl AsyncRead + Unpin>>) -> Option<T> {
    serde_json::from_str(&lines.next_line().await.ok()??).ok()
}

async fn write_line(write: &mut (impl AsyncWriteExt + Unpin), message: &impl Serialize) -> io::Result<()> {
    let mut line = serde_json::to_vec(message)?;
    line.push(b'\n');
    write.write_all(&line).await?;
    write.flush().await
}

// The keeper itself

/// Whether this process was started to keep a chat. If so, that is over once this returns.
pub fn run_if_asked() -> bool {
    let mut args = env::args_os().skip(1);
    if args.next().is_none_or(|first| first != KEEP) {
        return false;
    }
    let Some(file) = args.next().map(PathBuf::from) else { return true };
    if let Some(plan) = read_plan(&file) {
        job::share(&plan.group);
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build();
        runtime.expect("Windows can run it").block_on(serve(plan));
        let _ = fs::remove_file(file);
    }
    true
}

struct Claude {
    /// Ends the whole process tree when it goes.
    job: Job,
    _child: Child,
    input: UnboundedSender<String>,
    output: UnboundedReceiver<Line>,
}

impl Claude {
    fn start(plan: &Plan) -> Result<Self, String> {
        let failed = |e: io::Error| format!("Could not start {}: {e}", plan.exe.display());
        let mut command = claude_cli::command(&plan.exe);
        accounts::use_sign_in(&mut command, plan.sign_in.as_deref());
        let mut child = command.current_dir(&plan.cwd).args(&plan.args).spawn().map_err(failed)?;
        let job = Job::containing(child.raw_handle().unwrap_or_default() as _, plan.limits).map_err(failed)?;
        let (lines, output) = unbounded_channel();
        forward(child.stdout.take().expect("stdout is piped"), Source::Out, lines.clone());
        forward(child.stderr.take().expect("stderr is piped"), Source::Err, lines);
        let mut stdin = child.stdin.take().expect("stdin is piped");
        let (input, mut waiting) = unbounded_channel::<String>();
        // On its own, so that a Claude too busy to read holds nothing else up.
        tokio::spawn(async move {
            while let Some(line) = waiting.recv().await {
                if stdin.write_all(format!("{line}\n").as_bytes()).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });
        Ok(Self { job, _child: child, input, output })
    }
}

fn forward(source: impl AsyncRead + Unpin + Send + 'static, from: Source, lines: UnboundedSender<Line>) {
    tokio::spawn(async move {
        let mut reader = BufReader::new(source);
        let mut bytes = Vec::new();
        while reader.read_until(b'\n', &mut bytes).await.is_ok_and(|n| n > 0) {
            let text = String::from_utf8_lossy(&bytes).trim_end().to_string();
            bytes.clear();
            if !text.is_empty() && lines.send(Line { from, text, at: now_ms() }).is_err() {
                break;
            }
        }
    });
}

type Reader = Lines<BufReader<ReadHalf<NamedPipeServer>>>;
type Writer = WriteHalf<NamedPipeServer>;

/// Lets in whoever knows the key.
async fn accept(plan: Plan, mut server: NamedPipeServer, arrivals: UnboundedSender<(Reader, Writer)>) {
    while server.connect().await.is_ok() {
        let Ok(next) = ServerOptions::new().reject_remote_clients(true).create(&plan.pipe) else { return };
        let (client, key, arrivals) = (mem::replace(&mut server, next), plan.key.clone(), arrivals.clone());
        tokio::spawn(async move {
            let (read, write) = split(client);
            let mut lines = BufReader::new(read).lines();
            let first = timeout(KEY_LIMIT, read_line::<Order>(&mut lines)).await;
            if let Ok(Some(Order::Key(given))) = first
                && bool::from(given.as_bytes().ct_eq(key.as_bytes()))
            {
                let _ = arrivals.send((lines, write));
            }
        });
    }
}

/// What a keeper knows. `log` holds everything since the app last cleared it, except the
/// fragments of messages: each message also comes whole.
/// shortcut: the log is in memory with no limit, spill it to a file if long replies make it too large
struct Keeper {
    about: Value,
    log: Vec<Line>,
    client: Option<(u64, UnboundedSender<News>)>,
    /// A reply is being written, or something runs in the background.
    busy: bool,
    background: usize,
    scheduled: bool,
    quiet_since: Instant,
    over: bool,
}

impl Keeper {
    fn tell(&self, news: News) {
        if let Some((_, client)) = &self.client {
            let _ = client.send(news);
        }
    }

    fn heard(&mut self, line: Line) {
        self.quiet_since = Instant::now();
        let text = &line.text;
        if line.from == Source::Out && text.starts_with(r#"{"type":"stream_event""#) {
            return self.tell(News::Line(line));
        }
        if line.from == Source::Out {
            if text.starts_with(r#"{"type":"result""#) {
                self.busy = false;
            } else if text.contains(r#""subtype":"init""#) {
                self.busy = true;
            } else if text.contains(r#""subtype":"background_tasks_changed""#) {
                self.background = count_background(&serde_json::from_str(text).unwrap_or_default());
            }
        }
        self.tell(News::Line(line.clone()));
        self.log.push(line);
    }

    /// The latest app to connect is the one that counts.
    fn welcome(&mut self, number: u64, mut write: Writer) {
        let (client, mut news) = unbounded_channel();
        let _ = client.send(News::About(self.about.clone()));
        self.log.iter().cloned().for_each(|line| _ = client.send(News::Line(line)));
        if self.over {
            let _ = client.send(News::Over);
        }
        self.client = Some((number, client));
        tokio::spawn(async move {
            while let Some(news) = news.recv().await {
                if write_line(&mut write, &news).await.is_err() {
                    break;
                }
            }
        });
    }

    fn is_forgotten(&self) -> bool {
        let limit = match () {
            _ if self.over => IDLE_LIMIT,
            _ if self.scheduled => SCHEDULE_LIMIT,
            _ if self.busy || self.background > 0 => WORK_LIMIT,
            _ => IDLE_LIMIT,
        };
        self.client.is_none() && self.quiet_since.elapsed() > limit
    }
}

/// Runs Claude until the app ends it, or has been away for too long.
async fn serve(plan: Plan) {
    let first = ServerOptions::new().first_pipe_instance(true).reject_remote_clients(true).create(&plan.pipe);
    let Ok(first) = first else { return };
    let (arrivals, mut clients) = unbounded_channel();
    // They end with this, which closes the pipe.
    let mut tasks = JoinSet::new();
    tasks.spawn(accept(plan.clone(), first, arrivals));
    let mut claude = match Claude::start(&plan) {
        Ok(claude) => claude,
        Err(message) => {
            if let Ok(Some((_, mut write))) = timeout(START_LIMIT, clients.recv()).await {
                let _ = write_line(&mut write, &News::Failed(message)).await;
            }
            return;
        }
    };
    let mut keeper = Keeper {
        about: Value::Null,
        log: vec![],
        client: None,
        busy: false,
        background: 0,
        scheduled: false,
        quiet_since: Instant::now(),
        over: false,
    };
    let (orders, mut incoming) = unbounded_channel();
    let mut clock = interval(Duration::from_secs(30));
    let mut number = 0;
    loop {
        select! {
            line = claude.output.recv(), if !keeper.over => match line {
                Some(line) => keeper.heard(line),
                None => {
                    keeper.over = true;
                    keeper.tell(News::Over);
                }
            },
            Some((mut lines, write)) = clients.recv() => {
                number += 1;
                keeper.welcome(number, write);
                let (from, orders) = (number, orders.clone());
                tasks.spawn(async move {
                    while let Some(order) = read_line::<Order>(&mut lines).await {
                        let _ = orders.send((from, Some(order)));
                    }
                    let _ = orders.send((from, None));
                });
            }
            Some((from, order)) = incoming.recv() => {
                if keeper.client.as_ref().is_none_or(|(number, _)| *number != from) {
                    continue;
                }
                match order {
                    Some(Order::Say(text)) => {
                        let _ = claude.input.send(text.clone());
                        keeper.heard(Line { from: Source::In, text, at: now_ms() });
                    }
                    Some(Order::Limit(limits)) => _ = claude.job.limit(limits),
                    Some(Order::About { about, clear }) => {
                        if clear {
                            keeper.log.clear();
                        }
                        keeper.busy = !about["turn"].is_null();
                        keeper.background = about["background"].as_u64().unwrap_or_default() as usize;
                        keeper.scheduled = about["schedules"].as_array().is_some_and(|all| !all.is_empty());
                        keeper.about = about;
                    }
                    Some(Order::End) => return,
                    Some(Order::Key(_)) => {}
                    None => {
                        keeper.client = None;
                        keeper.quiet_since = Instant::now();
                    }
                }
            }
            _ = clock.tick() => if keeper.is_forgotten() {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, Write};

    /// Not a test itself: says back every line it is given.
    #[test]
    #[ignore = "started by the other tests"]
    fn echo() {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            println!("{line}");
            io::stdout().flush().unwrap();
        }
    }

    fn plan() -> Plan {
        Plan {
            exe: env::current_exe().unwrap(),
            cwd: env::temp_dir(),
            args: ["--ignored", "--exact", "keeper::tests::echo", "--nocapture"].map(String::from).into(),
            sign_in: None,
            limits: Limits { cpu: 50, memory: 50, total_cpu: 100, idle: false },
            group: String::new(),
            pipe: format!(r"\\.\pipe\clankergui-test-{}", random::<16>()),
            key: random::<16>(),
        }
    }

    /// Lines up to one with this text from Claude's side.
    async fn until(output: &mut UnboundedReceiver<Line>, text: &str) -> Vec<(Source, String)> {
        let mut seen = vec![];
        loop {
            let line = timeout(Duration::from_secs(10), output.recv()).await.expect("a line should come").unwrap();
            let last = line.from == Source::Out && line.text == text;
            // The test runner of the echo says a few things of its own.
            if line.from == Source::In || line.text.starts_with(['{', '#']) {
                seen.push((line.from, line.text));
            }
            if last {
                return seen;
            }
        }
    }

    #[tokio::test]
    async fn claude_outlives_the_app_and_is_found_again() {
        let plan = plan();
        let kept = tokio::spawn(serve(plan.clone()));
        let (first, mut output, about) = connect(&plan, START_LIMIT, false).await.unwrap();
        assert_eq!(about, Value::Null);
        first.say("#before".into()).unwrap();
        until(&mut output, "#before").await;
        first.about(json!({ "turn": "t" }), true);
        let fragment = r##"{"type":"stream_event","x":1}"##;
        for line in ["#one", fragment, "#two"] {
            first.say(line.into()).unwrap();
        }
        let live = until(&mut output, "#two").await;
        assert!(live.contains(&(Source::Out, fragment.into())), "fragments are passed on live");

        // The app goes, without ending anything, and Claude carries on.
        drop((first, output));
        let mut wrong = plan.clone();
        wrong.key = "guess".into();
        assert!(connect(&wrong, FIND_LIMIT, true).await.is_err());
        let (second, mut output, about) = connect(&plan, FIND_LIMIT, true).await.unwrap();
        assert_eq!(about, json!({ "turn": "t" }));
        let again = until(&mut output, "#two").await;
        let from = |source| again.iter().filter(|(from, _)| *from == source).map(|(_, text)| text.as_str()).collect::<Vec<_>>();
        assert_eq!((from(Source::In), from(Source::Out)), (vec!["#one", fragment, "#two"], vec!["#one", "#two"]));
        second.say("#three".into()).unwrap();
        until(&mut output, "#three").await;

        assert!(!kept.is_finished());
        second.end();
        timeout(Duration::from_secs(5), kept).await.expect("ending it ends it").unwrap();
        while output.recv().await.is_some() {}
        assert!(!second.is_open() && second.say("x".into()).is_err());
        assert!(connect(&plan, FIND_LIMIT, true).await.is_err());
    }

    #[tokio::test]
    async fn a_claude_that_cannot_start_says_why() {
        let plan = Plan { exe: "C:/nowhere/claude.exe".into(), ..plan() };
        tokio::spawn(serve(plan.clone()));
        let error = connect(&plan, START_LIMIT, false).await.err().unwrap();
        assert!(error.starts_with("Could not start C:/nowhere/claude.exe"), "{error}");
    }
}
