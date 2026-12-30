use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::Value;

/// Base64 grows data by a third, and the API refuses images over 5 MB once encoded.
const MAX_BYTES: usize = 3_750_000;

fn kind(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// The image's media type and base64 data, or None if it is not a usable image.
pub fn load(path: &Path) -> Option<(&'static str, String)> {
    if fs::metadata(path).ok()?.len() > MAX_BYTES as u64 {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Some((kind(&bytes)?, STANDARD.encode(bytes)))
}

fn stamp() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()
}

fn write(path: PathBuf, bytes: &[u8]) -> Result<PathBuf, String> {
    fs::write(&path, bytes).map_err(|e| format!("Could not save the file: {e}"))?;
    Ok(path)
}

pub fn save(folder: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let kind = kind(bytes).ok_or("That image format is not supported.")?;
    write(folder.join(format!("{}.{}", stamp(), kind.trim_start_matches("image/"))), bytes)
}

/// Saves a file of any kind that was pasted without saying where it came from.
pub fn save_file(folder: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let name: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let kept = name.chars().count().saturating_sub(80);
    let name: String = name.trim_end_matches(['.', ' ']).chars().skip(kept).collect();
    write(folder.join(format!("{}-{name}", stamp())), bytes)
}

/// Saves a picture from a `data:` address. The same picture always gets the same name.
pub fn save_address(folder: &Path, address: &str) -> Option<PathBuf> {
    let bytes = STANDARD.decode(address.split_once(";base64,")?.1).ok()?;
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    let path = folder.join(format!("{:016x}.{}", hasher.finish(), kind(&bytes)?.trim_start_matches("image/")));
    if path.is_file() { Some(path) } else { write(path, &bytes).ok() }
}

/// Deletes files that were pasted into a chat and pictures its tools handed back, leaving files
/// the user attached alone.
pub fn remove_pasted(folder: &Path, messages: &[Value]) {
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    let attached = messages.iter().flat_map(|m| list(&m["attachments"]));
    let returned = messages.iter().flat_map(|m| list(&m["parts"])).flat_map(|part| list(&part["media"]));
    let paths: Vec<Value> = attached.chain(returned).collect();
    for path in paths.iter().filter_map(Value::as_str).map(Path::new) {
        if path.parent() == Some(folder) {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn deleting_a_chat_only_removes_pasted_images() {
        let folder = std::env::temp_dir().join(format!("clankergui-test-{}", std::process::id()));
        let pasted_folder = folder.join("images");
        fs::create_dir_all(&pasted_folder).unwrap();
        let png = [0x89, b'P', b'N', b'G', 1, 2, 3];
        let pasted = save(&pasted_folder, &png).unwrap();
        let own = folder.join("own.png");
        fs::write(&own, png).unwrap();
        assert_eq!(load(&own).unwrap().0, "image/png");
        assert!(save(&pasted_folder, b"not an image").is_err());
        let address = format!("data:image/png;base64,{}", STANDARD.encode(png));
        let returned = save_address(&pasted_folder, &address).unwrap();
        assert_eq!(save_address(&pasted_folder, &address).as_ref(), Some(&returned));
        let notes = save_file(&pasted_folder, "..\\a:b?.txt", b"x").unwrap();
        assert_eq!(notes.parent(), Some(&*pasted_folder));
        assert!(notes.to_string_lossy().ends_with("-.._a_b_.txt"));

        remove_pasted(&pasted_folder, &[json!({ "attachments": [pasted, own, notes] }), json!({ "parts": [{ "media": [returned] }] })]);
        assert!(!pasted.exists() && !returned.exists() && !notes.exists() && own.exists());
        fs::remove_dir_all(&folder).unwrap();
    }
}
