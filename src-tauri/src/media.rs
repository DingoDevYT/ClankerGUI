//! Pictures, video and sound in chats: finding what a reply made or shows, and handing it to the page.

use std::{
    collections::HashMap,
    env,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;
use serde_json::Value;
use tauri::http::{Response, StatusCode, header};

use crate::util::random;

/// The most to show from one reply: files it names, and files its tools made without naming them.
const MAX_NAMED: usize = 24;
const MAX_MADE: usize = 12;
/// How much of a file goes out at once. Players ask for the next piece themselves.
const PIECE: u64 = 4 << 20;
const MAX_WHOLE: u64 = 64 << 20;
/// Clocks and file times differ a little.
const SLACK: i64 = 2_000;
/// An SVG opened by itself could otherwise run scripts.
const POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/// "image", "video" or "audio" for a file name, with its content type. Only what the page can play.
pub fn kind(path: &Path) -> Option<(&'static str, &'static str)> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => ("image", "image/png"),
        "jpg" | "jpeg" => ("image", "image/jpeg"),
        "gif" => ("image", "image/gif"),
        "webp" => ("image", "image/webp"),
        "avif" => ("image", "image/avif"),
        "bmp" => ("image", "image/bmp"),
        "svg" => ("image", "image/svg+xml"),
        "mp4" | "m4v" | "mov" => ("video", "video/mp4"),
        "webm" => ("video", "video/webm"),
        "mp3" => ("audio", "audio/mpeg"),
        "wav" => ("audio", "audio/wav"),
        "ogg" | "opus" => ("audio", "audio/ogg"),
        "m4a" => ("audio", "audio/mp4"),
        "flac" => ("audio", "audio/flac"),
        _ => return None,
    })
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Media {
    pub path: String,
    pub kind: &'static str,
    /// Where the page loads it from.
    pub id: String,
    /// The part of the message it belongs under.
    pub part: usize,
}

/// Files the page may load, under names that cannot be guessed.
#[derive(Default)]
pub struct Shelf(Mutex<Files>);

#[derive(Default)]
struct Files {
    by_id: HashMap<String, PathBuf>,
    ids: HashMap<PathBuf, String>,
}

impl Shelf {
    /// Changes whenever the file does, so an old picture is never shown for a new one.
    pub fn put(&self, path: &Path) -> Option<String> {
        kind(path)?;
        let time = modified(path)?;
        let Files { by_id, ids } = &mut *self.0.lock().unwrap();
        let id = ids.entry(path.into()).or_insert_with(random::<16>);
        by_id.entry(id.clone()).or_insert_with(|| path.into());
        Some(format!("{id}?{time}"))
    }

    /// The same for any file, for a phone that wants to keep it.
    pub fn offer(&self, path: &Path) -> Option<String> {
        modified(path)?;
        let id = random::<16>();
        self.0.lock().unwrap().by_id.insert(id.clone(), path.into());
        Some(id)
    }

    /// `keep` has a browser save the file instead of showing it.
    pub fn serve(&self, id: &str, range: Option<&str>, keep: bool) -> Response<Vec<u8>> {
        let path = self.0.lock().unwrap().by_id.get(id).cloned();
        path.and_then(|path| read(&path, range, keep)).unwrap_or_else(|| {
            Response::builder().status(StatusCode::NOT_FOUND).body(vec![]).expect("a plain status is valid")
        })
    }
}

fn read(path: &Path, range: Option<&str>, keep: bool) -> Option<Response<Vec<u8>>> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    let piece = range.map(|range| parse_range(range, size));
    let (first, last) = match piece {
        Some(None) => {
            let response = Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE);
            return response.header(header::CONTENT_RANGE, format!("bytes */{size}")).body(vec![]).ok();
        }
        Some(Some(piece)) => piece,
        None if size > MAX_WHOLE => return None,
        None => (0, size.saturating_sub(1)),
    };
    let mut bytes = Vec::new();
    file.seek(SeekFrom::Start(first)).ok()?;
    file.take(if size == 0 { 0 } else { last - first + 1 }).read_to_end(&mut bytes).ok()?;
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, if keep { "application/octet-stream" } else { kind(path)?.1 })
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "private, max-age=3600")
        .header(header::CONTENT_SECURITY_POLICY, POLICY)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    if keep {
        let name: String = path.file_name()?.to_str()?.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-_.".contains(&b) { char::from(b).into() } else { format!("%{b:02X}") }).collect();
        response = response.header(header::CONTENT_DISPOSITION, format!("attachment; filename*=UTF-8''{name}"));
    }
    if range.is_some() {
        response = response
            .status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {first}-{last}/{size}"));
    }
    response.body(bytes).ok()
}

/// The first and last byte to send, or None if the file has no such part.
fn parse_range(range: &str, size: u64) -> Option<(u64, u64)> {
    let (from, to) = range.strip_prefix("bytes=")?.split(',').next()?.split_once('-')?;
    let end = size.checked_sub(1)?;
    let (first, last) = match (from.trim().parse::<u64>(), to.trim().parse::<u64>()) {
        (Ok(first), Ok(last)) => (first, last.min(end)),
        (Ok(first), Err(_)) => (first, end),
        (Err(_), Ok(length)) => (size.saturating_sub(length), end),
        _ => return None,
    };
    (first <= last).then(|| (first, last.min(first + PIECE - 1)))
}

fn modified(path: &Path) -> Option<i64> {
    let file = fs::metadata(path).ok().filter(|file| file.is_file())?;
    let time = file.modified().unwrap_or(SystemTime::UNIX_EPOCH).duration_since(UNIX_EPOCH).unwrap_or_default();
    Some(time.as_millis() as i64)
}

/// Looks files up in a chat's folder, each only once: a long chat names the same ones over and over.
pub struct Lookup {
    cwd: PathBuf,
    /// Files by how they were written, with when they last changed.
    known: HashMap<String, Option<(PathBuf, i64)>>,
    /// Files that were fetched from the cloud, by their ids.
    sent: HashMap<String, PathBuf>,
}

impl Lookup {
    pub fn new(cwd: PathBuf, sent: HashMap<String, PathBuf>) -> Self {
        Self { cwd, known: HashMap::new(), sent }
    }

    fn find(&mut self, text: &str) -> Option<(PathBuf, i64)> {
        if let Some(known) = self.known.get(text) {
            return known.clone();
        }
        let found = resolve(text, &self.cwd).and_then(|path| modified(&path).map(|time| (path, time)));
        self.known.insert(text.into(), found.clone());
        found
    }
}

/// A file, and the part of the message it belongs under.
type Place = (PathBuf, usize);

/// What a reply shows: files its text names, files its tools made while it was written, and
/// pictures its tools handed back. `until` is when the reply was over: a file that changed after
/// that belongs to a later one. `all` leaves nothing out, however many there are.
fn in_reply(message: &Value, until: i64, all: bool, files: &mut Lookup, shelf: &Shelf) -> Vec<Media> {
    let Some(parts) = message["parts"].as_array() else { return vec![] };
    let started = message["startedAt"].as_i64();
    // A helper's steps count as part of the step that sent it off.
    let place = |index: usize| match parts[index]["parentId"].as_str() {
        Some(parent) => parts.iter().position(|part| part["id"] == parent).unwrap_or(index),
        None => index,
    };
    let (mut named, mut made): (Vec<Place>, Vec<Place>) = (vec![], vec![]);
    let add = |list: &mut Vec<Place>, path: PathBuf, index| {
        list.retain(|(old, _)| *old != path);
        list.push((path, index));
    };
    for (index, part) in parts.iter().enumerate() {
        match part["type"].as_str() {
            Some("text") if part["parentId"].is_null() => {
                for (path, _) in mentioned(part["text"].as_str().unwrap_or_default(), files) {
                    add(&mut named, path, index);
                }
            }
            Some("tool") => {
                let mut texts = vec![];
                strings(&part["input"], &mut texts);
                strings(&part["output"], &mut texts);
                let found: Vec<_> = texts.into_iter().flat_map(|text| mentioned(text, files)).collect();
                let new = |time: i64| started.is_some_and(|start| time >= start - SLACK && time <= until.saturating_add(SLACK));
                for (path, _) in found.into_iter().filter(|(_, time)| new(*time)) {
                    add(&mut made, path, place(index));
                }
                let pictures = part["media"].as_array().into_iter().flatten().filter_map(Value::as_str);
                let sent = part["files"].as_array().into_iter().flatten().filter_map(|file| files.sent.get(file["id"].as_str()?).cloned());
                for path in pictures.map(PathBuf::from).chain(sent).filter(|path| path.is_file()) {
                    add(&mut made, path, place(index));
                }
            }
            _ => {}
        }
    }
    made.retain(|(path, _)| named.iter().all(|(other, _)| other != path));
    let last = |list: Vec<Place>, most: usize| list.into_iter().rev().take(most).rev().collect::<Vec<_>>();
    let (most_made, most_named) = if all { (usize::MAX, usize::MAX) } else { (MAX_MADE, MAX_NAMED) };
    let mut shown = last(made, most_made);
    shown.extend(last(named, most_named));
    shown.into_iter().filter_map(|(path, part)| on_shelf(&path, part, shelf)).collect()
}

fn on_shelf(path: &Path, part: usize, shelf: &Shelf) -> Option<Media> {
    Some(Media { kind: kind(path)?.0, id: shelf.put(path)?, path: path.to_string_lossy().into_owned(), part })
}

/// What was sent along with these messages, by message.
pub fn attached(messages: &[Value], shelf: &Shelf) -> HashMap<String, Vec<Media>> {
    let media = messages.iter().map(|message| {
        let paths = message["attachments"].as_array().into_iter().flatten().filter_map(Value::as_str);
        let found = paths.filter_map(|path| on_shelf(Path::new(path), 0, shelf)).collect();
        (message["id"].as_str().unwrap_or_default().to_string(), found)
    });
    media.filter(|(_, media): &(_, Vec<_>)| !media.is_empty()).collect()
}

/// What each of these replies shows, by message. They come in the order they were written, up to
/// the latest one.
pub fn in_replies(replies: &[Value], all: bool, files: &mut Lookup, shelf: &Shelf) -> HashMap<String, Vec<Media>> {
    let until = |at: usize| {
        // A message sent in between starts the next reply while this one's steps still run. Such a
        // reply has no time of its own, nor have those from the Claude app.
        let next = at + if replies[at]["summary"]["durationMs"].is_null() { 2 } else { 1 };
        replies.get(next).and_then(|reply| reply["startedAt"].as_i64()).unwrap_or(i64::MAX)
    };
    let id = |reply: &Value| reply["id"].as_str().unwrap_or_default().to_string();
    let media = replies.iter().enumerate().map(|(at, reply)| (id(reply), in_reply(reply, until(at), all, files, shelf)));
    media.filter(|(_, media)| !media.is_empty()).collect()
}

fn strings<'a>(value: &'a Value, found: &mut Vec<&'a str>) {
    match value {
        Value::String(text) => found.push(text),
        Value::Array(items) => items.iter().for_each(|item| strings(item, found)),
        Value::Object(fields) => fields.values().for_each(|field| strings(field, found)),
        _ => {}
    }
}

/// The media files a text names that are really there, with when they last changed.
fn mentioned(text: &str, files: &mut Lookup) -> Vec<(PathBuf, i64)> {
    let mut found = vec![];
    for line in text.lines() {
        for (dot, _) in line.match_indices('.') {
            let length = line[dot + 1..].bytes().take_while(u8::is_ascii_alphanumeric).count();
            let end = dot + 1 + length;
            // As in notes.png.txt, which is no picture.
            if line[end..].strip_prefix('.').is_some_and(|rest| rest.starts_with(char::is_alphanumeric)) {
                continue;
            }
            if length > 5 || kind(Path::new(&format!("x{}", &line[dot..end]))).is_none() {
                continue;
            }
            found.extend(readings(&line[..end]).into_iter().find_map(|reading| files.find(reading)));
        }
    }
    found
}

/// A path can hold spaces, so there are several ways to read where one that ends here begins.
/// The longest comes first.
fn readings(before: &str) -> Vec<&str> {
    let bytes = before.as_bytes();
    let drive = (0..bytes.len().saturating_sub(2)).rev().find(|&i| {
        let starts = i == 0 || !bytes[i - 1].is_ascii_alphanumeric();
        starts && bytes[i].is_ascii_alphabetic() && bytes[i + 1] == b':' && matches!(bytes[i + 2], b'\\' | b'/')
    });
    let after = |text: &'_ str, ends: fn(char) -> bool| text.rfind(ends).map_or(0, |i| i + text[i..].chars().next().map_or(0, char::len_utf8));
    let quoted = &before[after(before, |c| "\"'`<>|*?()[]{}\t".contains(c))..];
    let word = &quoted[after(quoted, char::is_whitespace)..];
    let value = &word[after(word, |c| c == '=')..];
    let mut readings: Vec<&str> = drive.map(|i| &before[i..]).into_iter().chain([quoted.trim(), word, value]).collect();
    readings.dedup();
    readings
}

fn resolve(text: &str, cwd: &Path) -> Option<PathBuf> {
    let text = text.strip_prefix("file:///").unwrap_or(text);
    // Only looking at a path on another computer would already sign in there.
    if text.starts_with("\\\\") || text.starts_with("//") {
        return None;
    }
    let text = text.replace("\\\\", "\\").replace("%20", " ");
    let bytes = text.as_bytes();
    let path = match bytes {
        // Git Bash writes C:\work as /c/work.
        [b'/', drive, b'/', ..] if drive.is_ascii_alphabetic() => PathBuf::from(format!("{}:{}", *drive as char, &text[2..])),
        [b'~', b'/' | b'\\', ..] => PathBuf::from(env::var_os("USERPROFILE")?).join(&text[2..]),
        _ => cwd.join(&text),
    };
    let path: PathBuf = path.components().collect();
    path.is_file().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::now_ms;
    use serde_json::json;

    fn folder() -> PathBuf {
        let folder = env::temp_dir().join(format!("clankergui media {}", random::<8>()));
        fs::create_dir_all(folder.join("out")).unwrap();
        folder
    }

    #[test]
    fn paths_are_found_however_they_are_written() {
        let folder = folder();
        let file = |name: &str| {
            fs::write(folder.join(name), "x").unwrap();
            folder.join(name)
        };
        let (plain, spaced, clip) = (file("a.png"), file("my art.PNG"), file("out\\clip.mp4"));
        let full = plain.to_string_lossy().into_owned();
        let bash = format!("/{}{}", full[..1].to_lowercase(), full[2..].replace('\\', "/"));
        let mentioned = |text: &str, folder: &Path| -> Vec<PathBuf> {
            mentioned(text, &mut Lookup::new(folder.into(), HashMap::new())).into_iter().map(|(path, _)| path).collect()
        };
        for text in [
            "Saved a.png.", "`a.png`", "![Art](a.png)", "ffmpeg -i x --out=a.png", "see ./a.png, or not", &full, &format!("Wrote {full}!"),
            &format!("\"{}\"", full.replace('\\', "\\\\")), &bash, &format!("[Art](file:///{})", full.replace('\\', "/").replace(' ', "%20")),
        ] {
            assert_eq!(mentioned(text, &folder), std::slice::from_ref(&plain), "{text}");
        }
        assert_eq!(mentioned("'my art.PNG' and out/clip.mp4", &folder), [spaced, clip]);
        for text in ["b.png", "a.png.txt", "a.pngs", "https://example.com/a.png", r"\\server\share\a.png", "//server/a.png", ""] {
            assert!(mentioned(text, &folder).is_empty(), "{text}");
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_reply_shows_what_it_names_and_what_it_made() {
        let folder = folder();
        for name in ["old.png", "new.png", "named.png", "tool.png", "helper.webm"] {
            fs::write(folder.join(name), "x").unwrap();
        }
        let old = File::options().write(true).open(folder.join("old.png")).unwrap();
        old.set_modified(SystemTime::UNIX_EPOCH).unwrap();
        let tool = |id: &str, parent: Option<&str>, output: &str| json!({ "type": "tool", "id": id, "parentId": parent, "input": {}, "output": output });
        let mut screenshot = tool("c", None, "[image]");
        screenshot["media"] = json!([folder.join("tool.png")]);
        let mut reply = json!({ "startedAt": now_ms() - 1_000, "parts": [
            { "type": "text", "text": "I will make named.png" },
            tool("a", None, "old.png\nnew.png\nnamed.png"),
            tool("b", Some("a"), "helper.webm"),
            screenshot,
            { "type": "text", "text": "Here is named.png" },
        ] });
        let shelf = Shelf::default();
        let shown = |reply: &Value| -> Vec<_> {
            let name = |m: Media| (Path::new(&m.path).file_name().unwrap().to_string_lossy().into_owned(), m.kind, m.part);
            in_reply(reply, i64::MAX, false, &mut Lookup::new(folder.clone(), HashMap::new()), &shelf).into_iter().map(name).collect()
        };
        let own = |name: &str, kind, part| (String::from(name), kind, part);
        let all = [own("new.png", "image", 1), own("helper.webm", "video", 1), own("tool.png", "image", 3), own("named.png", "image", 4)];
        assert_eq!(shown(&reply), all);
        // Without knowing when it began, there is no telling what it made.
        reply.as_object_mut().unwrap().remove("startedAt");
        assert_eq!(shown(&reply), all[2..]);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_file_shows_under_the_reply_that_made_it_last() {
        let folder = folder();
        fs::write(folder.join("a.png"), "x").unwrap();
        let now = now_ms();
        let step = json!({ "type": "tool", "id": "t", "parentId": null, "input": {}, "output": "a.png" });
        let reply = |id: &str, ago: i64, took: Value| {
            json!({ "id": id, "startedAt": now - ago, "parts": [step], "summary": { "durationMs": took } })
        };
        let shown = |replies: &[Value]| {
            let found = in_replies(replies, false, &mut Lookup::new(folder.clone(), HashMap::new()), &Shelf::default());
            let mut ids: Vec<String> = found.into_keys().collect();
            ids.sort();
            ids.concat()
        };
        assert_eq!(shown(&[reply("1", 90_000, json!(5)), reply("2", 60_000, json!(5)), reply("3", 30_000, json!(5))]), "3");
        // One that a message was sent into went on while the next was being written.
        assert_eq!(shown(&[reply("1", 90_000, json!(5)), reply("2", 60_000, Value::Null), reply("3", 30_000, json!(5))]), "23");
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn looking_for_everything_leaves_nothing_out() {
        let folder = folder();
        let names: Vec<String> = (0..MAX_MADE + 3).map(|n| format!("{n}.png")).collect();
        names.iter().for_each(|name| fs::write(folder.join(name), "x").unwrap());
        let step = json!({ "type": "tool", "id": "t", "parentId": null, "input": {}, "output": names.join("\n") });
        let reply = json!({ "id": "r", "startedAt": now_ms() - 1_000, "parts": [step] });
        let shelf = Shelf::default();
        let count = |all| in_replies(std::slice::from_ref(&reply), all, &mut Lookup::new(folder.clone(), HashMap::new()), &shelf)["r"].len();
        assert_eq!((count(false), count(true)), (MAX_MADE, MAX_MADE + 3));
        let sent = json!({ "id": "u", "attachments": [folder.join("0.png"), folder.join("gone.png"), folder] });
        let plain = json!({ "id": "p", "parts": [] });
        let found = attached(&[sent, plain], &shelf);
        assert_eq!((found.len(), found["u"].len()), (1, 1));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn files_are_handed_out_in_pieces_and_only_by_their_id() {
        let folder = folder();
        let path = folder.join("clip.mp4");
        fs::write(&path, b"0123456789").unwrap();
        let shelf = Shelf::default();
        let id = shelf.put(&path).unwrap();
        assert_eq!(shelf.put(&path).unwrap(), id);
        let id = id.split_once('?').unwrap().0;
        let get = |range| {
            let response = shelf.serve(id, range, false);
            let part = response.headers().get(header::CONTENT_RANGE).map(|v| v.to_str().unwrap().to_string());
            (response.status().as_u16(), part, String::from_utf8(response.into_body()).unwrap())
        };
        let part = |text: &str| Some(text.to_string());
        assert_eq!(get(None), (200, None, "0123456789".into()));
        assert_eq!(get(Some("bytes=2-4")), (206, part("bytes 2-4/10"), "234".into()));
        assert_eq!(get(Some("bytes=7-")), (206, part("bytes 7-9/10"), "789".into()));
        assert_eq!(get(Some("bytes=-2")), (206, part("bytes 8-9/10"), "89".into()));
        assert_eq!(get(Some("bytes=20-")).0, 416);
        assert_eq!(shelf.serve("guess", None, false).status(), 404);
        // Any file can be offered to keep, but only that way.
        let notes = std::env::temp_dir().join(format!("clankergui é {}.7z.001", random::<8>()));
        fs::write(&notes, "part").unwrap();
        let id = shelf.offer(&notes).unwrap();
        let kept = shelf.serve(&id, None, true);
        let name = kept.headers()[header::CONTENT_DISPOSITION].to_str().unwrap().to_string();
        assert!(name.starts_with("attachment; filename*=UTF-8''clankergui%20%C3%A9%20") && name.ends_with(".7z.001"));
        assert_eq!((kept.body().as_slice(), shelf.serve(&id, None, false).status().as_u16()), (&b"part"[..], 404));
        fs::remove_file(notes).unwrap();
        fs::write(folder.join("notes.txt"), "x").unwrap();
        assert!(shelf.put(&folder.join("notes.txt")).is_none());
        assert_eq!(parse_range("bytes=0-", PIECE * 3), Some((0, PIECE - 1)));
        fs::remove_dir_all(folder).unwrap();
    }
}
