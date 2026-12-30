//! Files copied in Explorer. The page only gets their contents, and Claude needs to know where they are.

use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, ptr::null_mut};

use windows_sys::Win32::{
    System::{
        DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
        Ole::CF_HDROP,
    },
    UI::Shell::{DragQueryFileW, HDROP},
};

/// Empty when something else was copied.
pub fn files() -> Vec<PathBuf> {
    // SAFETY: the handle stays valid while the clipboard is open, and it is only read.
    unsafe {
        if OpenClipboard(null_mut()) == 0 {
            return vec![];
        }
        let drop = GetClipboardData(CF_HDROP.into());
        let paths = if drop.is_null() { vec![] } else { names(drop) };
        CloseClipboard();
        paths
    }
}

/// # Safety
/// `drop` has to be a valid list of files, as Explorer makes it.
unsafe fn names(drop: HDROP) -> Vec<PathBuf> {
    let name = |index| {
        // SAFETY: the buffer is as long as Windows says the name is, with its closing zero.
        unsafe {
            let length = DragQueryFileW(drop, index, null_mut(), 0) + 1;
            let mut name = vec![0; length as usize];
            let written = DragQueryFileW(drop, index, name.as_mut_ptr(), length);
            PathBuf::from(OsString::from_wide(&name[..written as usize]))
        }
    };
    // SAFETY: asking for the count writes nothing.
    let count = unsafe { DragQueryFileW(drop, u32::MAX, null_mut(), 0) };
    (0..count).map(name).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::windows::ffi::OsStrExt, ptr::copy_nonoverlapping};
    use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};

    /// On a list of its own: the clipboard belongs to whoever is using the PC.
    #[test]
    fn copied_files_are_read_with_their_whole_paths() {
        let paths = [r"C:\my work\é 🤖.png", r"C:\folder"];
        // DROPFILES: where the names start, a point, and two flags, the last for wide characters.
        let mut data: Vec<u8> = [20u32, 0, 0, 0, 1].iter().flat_map(|n| n.to_le_bytes()).collect();
        for path in paths {
            data.extend(OsString::from(path).encode_wide().chain([0]).flat_map(u16::to_le_bytes));
        }
        data.extend([0, 0]);
        // SAFETY: the memory is as large as what is copied into it.
        let found = unsafe {
            let memory = GlobalAlloc(GMEM_MOVEABLE, data.len());
            copy_nonoverlapping(data.as_ptr(), GlobalLock(memory).cast(), data.len());
            GlobalUnlock(memory);
            names(memory)
        };
        assert_eq!(found, paths.map(PathBuf::from));
    }
}
