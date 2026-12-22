use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::null;

use windows_sys::Win32::Foundation::ERROR_SUCCESS;
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_DWORD, REG_SZ, RegDeleteTreeW, RegSetKeyValueW,
};
use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};

use super::{copy_executable, sibling};
use crate::config::VERSION;
use crate::platform::{no_console, spawn_detached, wide};

const EXE: &str = "selfcut-companion.exe";
const SCHEME: &str = r"Software\Classes\selfcut";
const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\SelfCut Companion";

fn folder(home: &Path) -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(r"AppData\Local"))
        .join(r"Programs\SelfCut Companion")
}

pub fn executable(home: &Path) -> PathBuf {
    folder(home).join(EXE)
}

/// What `put` replaces.
pub fn target(home: &Path) -> PathBuf {
    executable(home)
}

pub fn start(exe: &Path, args: &[OsString]) -> io::Result<()> {
    spawn_detached(Command::new(exe).args(args))
}

pub fn put(new: &Path, home: &Path) -> io::Result<()> {
    let exe = executable(home);
    std::fs::create_dir_all(folder(home))?;
    let temp = sibling(&exe, "new");
    copy_executable(new, &temp)?;
    swap(&temp, &exe).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })?;
    // Settings > Apps shows it. An update replaces the file and nothing else
    // that `register` wrote.
    let version = super::version_of(&exe).map_or(VERSION.to_owned(), |found| found.to_string());
    set_text(UNINSTALL, "DisplayVersion", &version)
}

/// Windows lets nobody replace a program that runs, unless the file also goes
/// by another name. So it gets one first, and the new one takes its place in a
/// single step.
fn swap(new: &Path, exe: &Path) -> io::Result<()> {
    if !exe.exists() {
        return std::fs::rename(new, exe);
    }
    let old = sibling(exe, "old.exe");
    std::fs::hard_link(exe, &old).or_else(|_| copy_executable(exe, &old))?;
    let mut swapped = std::fs::rename(new, exe);
    if swapped.is_err() {
        // Older systems and other file systems take two steps. Should the
        // machine be turned off between them, links start the old one by its
        // other name, and it puts itself back (`repair`).
        let aside = sibling(exe, "old");
        swapped = links_start(&old).and_then(|()| std::fs::rename(exe, &aside)).and_then(|()| {
            std::fs::rename(new, exe).inspect_err(|_| {
                let _ = std::fs::rename(&aside, exe);
            })
        });
        let _ = links_start(exe);
        let _ = std::fs::remove_file(&aside);
    }
    // While it runs it stays, until the next start of the new one.
    let _ = std::fs::remove_file(&old);
    swapped
}

fn links_start(exe: &Path) -> io::Result<()> {
    let command = format!("\"{}\" \"%1\"", exe.display());
    set_text(&format!(r"{SCHEME}\shell\open\command"), "", &command)
}

pub fn register(home: &Path) -> io::Result<()> {
    let path = executable(home);
    let exe = path.to_string_lossy();
    set_text(SCHEME, "", "URL:SelfCut Companion")?;
    set_text(SCHEME, "URL Protocol", "")?;
    set_text(&format!(r"{SCHEME}\DefaultIcon"), "", &format!("\"{exe}\",0"))?;
    links_start(&path)?;
    // The entry in Settings > Apps, where people look to remove something.
    set_text(UNINSTALL, "DisplayName", "SelfCut Companion")?;
    set_text(UNINSTALL, "Publisher", "SelfCut")?;
    set_text(UNINSTALL, "DisplayIcon", &format!("\"{exe}\",0"))?;
    set_text(UNINSTALL, "InstallLocation", &folder(home).to_string_lossy())?;
    set_text(UNINSTALL, "UninstallString", &format!("\"{exe}\" uninstall"))?;
    set_text(UNINSTALL, "QuietUninstallString", &format!("\"{exe}\" uninstall"))?;
    set_number(UNINSTALL, "NoModify", 1)?;
    set_number(UNINSTALL, "NoRepair", 1)?;
    associations_changed();
    Ok(())
}

pub fn unregister(_home: &Path) {
    for key in [SCHEME, UNINSTALL] {
        // SAFETY: a null-terminated string that lives through the call.
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(key).as_ptr()) };
    }
    associations_changed();
}

/// A running program cannot delete itself, and `uninstall` is the installed
/// copy. A shell does it a moment after this process ends. The folder travels
/// in the environment, so no name in it is ever read as a command.
pub fn remove(home: &Path) -> io::Result<()> {
    let folder = folder(home);
    if !folder.exists() || std::fs::remove_dir_all(&folder).is_ok() {
        return Ok(());
    }
    let mut command = Command::new("cmd.exe");
    std::os::windows::process::CommandExt::raw_arg(
        &mut command,
        r#"/D /C "ping -n 4 127.0.0.1 >nul & rmdir /S /Q "%SELFCUT_REMOVE%"""#,
    );
    command.env("SELFCUT_REMOVE", &folder).current_dir(home);
    no_console(&mut command);
    command.spawn().map(drop)
}

fn set_text(key: &str, name: &str, value: &str) -> io::Result<()> {
    let value = wide(value);
    set(key, name, REG_SZ, value.as_ptr().cast(), size_of_val(value.as_slice()))
}

fn set_number(key: &str, name: &str, value: u32) -> io::Result<()> {
    set(key, name, REG_DWORD, (&raw const value).cast(), size_of::<u32>())
}

fn set(
    key: &str,
    name: &str,
    kind: u32,
    data: *const std::ffi::c_void,
    size: usize,
) -> io::Result<()> {
    let (key, name) = (wide(key), wide(name));
    // SAFETY: the strings are null-terminated, and `data` points to `size`
    // bytes the caller keeps alive.
    let result = unsafe {
        RegSetKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), kind, data, size as u32)
    };
    match result {
        ERROR_SUCCESS => Ok(()),
        code => Err(io::Error::from_raw_os_error(code as i32)),
    }
}

fn associations_changed() {
    // SAFETY: this event takes no item.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, null(), null()) };
}
