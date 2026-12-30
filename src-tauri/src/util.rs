use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

/// Milliseconds since 1970.
pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

/// A random UUID, for what has to have an id of that form.
pub fn uuid() -> String {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).expect("Windows always provides randomness");
    (bytes[6], bytes[8]) = (bytes[6] & 0x0F | 0x40, bytes[8] & 0x3F | 0x80);
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    [&hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..]].join("-")
}

/// Where the owner's browser puts things too.
pub fn downloads() -> Result<PathBuf, String> {
    let folder = env::var_os("USERPROFILE").map(|home| Path::new(&home).join("Downloads"));
    folder.filter(|folder| folder.is_dir()).ok_or("There is no Downloads folder to save it in.".into())
}

/// A file name that is safe on Windows, whoever thought of it.
pub fn plain_name(name: &str) -> String {
    let name: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let kept = name.chars().count().saturating_sub(120);
    let name: String = name.trim_end_matches(['.', ' ']).chars().skip(kept).collect();
    if name.is_empty() { "file".into() } else { name }
}

/// Puts a file in a folder without replacing another: a second report.pdf becomes "report (2).pdf".
pub fn move_into(folder: &Path, name: &str, file: &Path) -> Result<PathBuf, String> {
    let failed = |e: std::io::Error| format!("Could not save {name}: {e}");
    let name = plain_name(name);
    let (stem, extension) = name.rsplit_once('.').filter(|(stem, _)| !stem.is_empty()).map_or((&*name, String::new()), |(s, e)| (s, format!(".{e}")));
    let names = (1..).map(|n| if n == 1 { name.clone() } else { format!("{stem} ({n}){extension}") });
    let place = names.map(|name| folder.join(name)).find(|place| !place.exists()).unwrap_or_default();
    // Another drive cannot be moved to.
    fs::rename(file, &place).or_else(|_| fs::copy(file, &place).and_then(|_| fs::remove_file(file))).map_err(failed)?;
    Ok(place)
}

/// Text that cannot be guessed, made from `N` bytes of the system's secure randomness.
pub fn random<const N: usize>() -> String {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("Windows always provides randomness");
    URL_SAFE_NO_PAD.encode(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_file_never_replaces_another() {
        let folder = env::temp_dir().join(format!("clankergui-util-{}", random::<8>()));
        fs::create_dir_all(&folder).unwrap();
        let save = |name: &str| {
            fs::write(folder.join("incoming"), name).unwrap();
            let place = move_into(&folder, name, &folder.join("incoming")).unwrap();
            place.file_name().unwrap().to_string_lossy().into_owned()
        };
        assert_eq!([save("a.7z.001"), save("a.7z.001"), save("notes"), save("notes")], ["a.7z.001", "a.7z (2).001", "notes", "notes (2)"]);
        assert_eq!(save("..\\a:b?.txt "), ".._a_b_.txt");
        assert_eq!(fs::read_to_string(folder.join("a.7z.001")).unwrap(), "a.7z.001");
        fs::remove_dir_all(folder).unwrap();
    }
}
