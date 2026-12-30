use std::{
    fs,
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

pub fn save(folder: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let kind = kind(bytes).ok_or("That image format is not supported.")?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let path = folder.join(format!("{stamp}.{}", kind.trim_start_matches("image/")));
    fs::write(&path, bytes).map_err(|e| format!("Could not save the image: {e}"))?;
    Ok(path)
}

/// Deletes images that were pasted into a chat, leaving files the user attached alone.
pub fn remove_pasted(folder: &Path, messages: &[Value]) {
    let attached = messages.iter().flat_map(|m| m["attachments"].as_array().into_iter().flatten());
    for path in attached.filter_map(Value::as_str).map(Path::new) {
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

        remove_pasted(&pasted_folder, &[json!({ "attachments": [pasted, own] }), json!({ "role": "user" })]);
        assert!(!pasted.exists() && own.exists());
        fs::remove_dir_all(&folder).unwrap();
    }
}
