//! Settling in, silently: the binary copies itself to where the user's own
//! applications go, tells the system that `selfcut://` links are for it, and
//! that is the whole installation. No administrator, no wizard, nothing at login.

use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde_json::json;

use crate::client::Client;
use crate::config::Config;
use crate::platform::spawn_detached;
use crate::update::Version;
use crate::util::sibling;
use crate::{instance, log};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod system;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod system;
#[cfg(windows)]
#[path = "windows.rs"]
mod system;

/// The executable of the installed copy, whether or not it is there.
pub fn installed_exe() -> Option<PathBuf> {
    Some(system::executable(&home()?))
}

fn home() -> Option<PathBuf> {
    std::env::home_dir().filter(|home| home.is_absolute())
}

fn no_home() -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, "no home folder")
}

/// Whether this very process is the installed copy.
pub fn is_installed() -> bool {
    let real = |path: PathBuf| std::fs::canonicalize(path).ok();
    let this = std::env::current_exe().ok().and_then(real);
    this.is_some() && this == installed_exe().and_then(real)
}

/// What to put in an MCP client's configuration: a path that updates keep.
pub fn command() -> PathBuf {
    installed_exe()
        .filter(|exe| exe.is_file())
        .or_else(|| std::env::current_exe().ok())
        .unwrap_or_else(|| "selfcut-companion".into())
}

/// Ask a binary what it is. Doubles as the proof that it runs here.
pub fn version_of(exe: &Path) -> Option<Version> {
    let mut command = Command::new(exe);
    command.arg("version").stdin(std::process::Stdio::null());
    crate::platform::no_console(&mut command);
    let output = command.output().ok().filter(|output| output.status.success())?;
    Version::parse(String::from_utf8_lossy(&output.stdout).trim())
}

pub fn make_executable(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    std::fs::set_permissions(path, std::os::unix::fs::PermissionsExt::from_mode(0o755))?;
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Start the tray app in the background: the installed copy if there is one,
/// else this binary, which may then install itself.
pub fn launch(config: &Config) -> io::Result<()> {
    let args = config.to_args();
    // A binary under development stands for itself.
    let installed = installed_exe().filter(|exe| exe.is_file() && !cfg!(debug_assertions));
    if let Some(exe) = installed.filter(|_| config.install) {
        return system::start(&exe, &args);
    }
    spawn_detached(Command::new(std::env::current_exe()?).args(args))
}

/// Replace the installed executable by `new`, in one step, also while it runs.
pub fn put(new: &Path) -> io::Result<()> {
    system::put(new, &home().ok_or_else(no_home)?)
}

/// Copied by content: a clone would keep the mark of a downloaded file, which
/// macOS then asks about at every start.
fn copy_executable(from: &Path, to: &Path) -> io::Result<()> {
    let result = std::fs::read(from)
        .and_then(|bytes| std::fs::write(to, bytes))
        .and_then(|()| make_executable(to));
    if result.is_err() {
        let _ = std::fs::remove_file(to);
    }
    result
}

/// Move `new` to `current`, setting `current` aside meanwhile: a running
/// program can be renamed on every system, but not always replaced.
#[cfg(any(windows, target_os = "macos"))]
fn swap(new: &Path, current: &Path) -> io::Result<()> {
    let old = sibling(current, "old");
    let had = current.exists();
    if had {
        std::fs::rename(current, &old)?;
    }
    if let Err(err) = std::fs::rename(new, current) {
        if had {
            let _ = std::fs::rename(&old, current);
        }
        return Err(err);
    }
    let _ = if old.is_dir() { std::fs::remove_dir_all(&old) } else { std::fs::remove_file(&old) };
    Ok(())
}

/// The previous executable, which could not be deleted while it ran.
pub fn remove_leftovers() {
    let Some(folder) = installed_exe().and_then(|exe| Some(exe.parent()?.to_owned())) else {
        return;
    };
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(".selfcut-companion") && name.ends_with(".old") {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Install this binary. The caller starts it.
pub async fn install(config: &Config) -> io::Result<()> {
    stop_running(config).await;
    let home = home().ok_or_else(no_home)?;
    put(&std::env::current_exe()?)?;
    system::register(&home)?;
    log!("installed");
    Ok(())
}

/// Remove the app, its registration and its private state. What the user made
/// with it, projects and renders, is theirs.
pub async fn uninstall(config: &Config) -> io::Result<()> {
    stop_running(config).await;
    let home = home().ok_or_else(no_home)?;
    system::unregister(&home);
    system::remove(&home)?;
    match std::fs::remove_dir_all(&config.state_dir) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

/// Politely, then wait for it to be gone.
pub async fn stop_running(config: &Config) -> bool {
    let Some(client) = Client::find(config).await else { return false };
    let _ = client.post("/v1/control/quit", &json!({})).await;
    for _ in 0..100 {
        if !instance::is_running(&config.state_dir) {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    true
}

/// A plain start of a binary that is not the installed one, a download just
/// double-clicked: put it where it belongs and carry on from there. An older
/// download does not undo an update.
pub async fn settle(config: &Config) -> bool {
    if cfg!(debug_assertions) || !config.install || !config.tray || is_installed() {
        return false;
    }
    let Some(exe) = installed_exe() else { return false };
    let newer = !exe.is_file()
        || tokio::task::spawn_blocking(move || version_of(&exe))
            .await
            .ok()
            .flatten()
            .is_none_or(|installed| installed < Version::current());
    if newer && let Err(err) = install(config).await {
        log!("not installed: {err}");
        return false;
    }
    launch(config).is_ok()
}

#[cfg(unix)]
fn run_quietly(program: &str, args: &[&std::ffi::OsStr]) -> bool {
    let mut command = Command::new(program);
    command.args(args);
    command.stdin(std::process::Stdio::null());
    command.stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    command.status().is_ok_and(|status| status.success())
}
