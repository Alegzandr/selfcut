//! Settling in, silently: the binary copies itself to where the user's own
//! applications go, tells the system that `selfcut://` links are for it, and
//! that is the whole installation. No administrator, no wizard, nothing at login.

use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde_json::json;

use crate::client::Client;
use crate::config::{Config, patience};
use crate::platform::spawn_detached;
use crate::update::Version;
use crate::util::{base_name, sibling};
use crate::{instance, log, trial};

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
    // Asked once: after an update this process runs a file that is gone.
    static ANSWER: OnceLock<bool> = OnceLock::new();
    *ANSWER.get_or_init(|| {
        let real = |path: PathBuf| std::fs::canonicalize(path).ok();
        let this = std::env::current_exe().ok().and_then(real);
        this.is_some() && this == installed_exe().and_then(real)
    })
}

/// What to put in an MCP client's configuration: a path that updates keep.
pub fn command() -> PathBuf {
    installed_exe()
        .filter(|exe| exe.is_file())
        .or_else(|| std::env::current_exe().ok())
        .unwrap_or_else(|| "selfcut-companion".into())
}

/// Cold, off a slow disk and past a virus scanner.
const SPEAKS: Duration = Duration::from_secs(20);

/// Ask a binary what it is. Doubles as the proof that it runs here.
pub fn version_of(exe: &Path) -> Option<Version> {
    let output = ask(Command::new(exe).arg("version"), SPEAKS)?;
    Version::parse(output.trim())
}

/// What a program prints, if it ends well and in time.
pub fn ask(command: &mut Command, limit: Duration) -> Option<String> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    crate::platform::no_console(command);
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, printed) = std::sync::mpsc::channel();
    // Apart, since a pipe has no time limit, and a child of the child may keep
    // it open for ever.
    std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stdout.read_to_end(&mut text);
        let _ = sender.send(String::from_utf8_lossy(&text).into_owned());
    });
    let deadline = Instant::now() + limit;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(20));
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let text = printed.recv_timeout(Duration::from_secs(1)).ok()?;
    status.success().then_some(text)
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
    // A binary under development stands for itself, unless it was installed.
    let stands_in = cfg!(debug_assertions) && !is_installed();
    let installed = installed_exe().filter(|exe| exe.is_file() && !stands_in);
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

/// What an interrupted installation left next to the installed copy, and the
/// executables that could not be deleted while they ran.
pub fn remove_leftovers() {
    if let Some(home) = home() {
        remove_leftovers_of(&system::target(&home));
    }
}

fn remove_leftovers_of(target: &Path) {
    let Some(folder) = target.parent() else { return };
    let ours = format!(".{}.", base_name(target));
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        // `sibling` puts twelve characters between the two.
        let Some(end) = name.strip_prefix(&ours).and_then(|rest| rest.get(12..)) else { continue };
        if LEFTOVERS.contains(&end) {
            let path = entry.path();
            let _ = if path.is_dir() {
                std::fs::remove_dir_all(path)
            } else {
                std::fs::remove_file(path)
            };
        }
    }
}

/// Every suffix the three systems give `sibling` for the installed copy.
const LEFTOVERS: [&str; 4] = [".new", ".old", ".new.app", ".old.exe"];

/// Install this binary. The caller starts it.
pub async fn install(config: &Config) -> io::Result<()> {
    make_way(config).await?;
    let home = home().ok_or_else(no_home)?;
    put(&std::env::current_exe()?)?;
    system::register(&home)?;
    // Whatever was on trial there is gone.
    trial::end(&config.state_dir);
    log!("installed");
    Ok(())
}

/// The running one ends when it has nothing left to do. An export that took an
/// hour is not lost to an installation nobody had to do right now.
async fn make_way(config: &Config) -> io::Result<()> {
    let deadline = tokio::time::Instant::now() + patience(WORK_ENDS);
    let mut said = false;
    while let Some(client) = Client::find(config).await {
        match client.post("/v1/control/quit", &json!({ "ifIdle": true })).await {
            Err(err) if err.code == "busy" => {}
            _ => {
                wait_until_gone(config).await;
                return Ok(());
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(io::Error::other(
                "the running Companion is still busy with an export or a conversion. Install \
                 again when it is done, or stop it first with `selfcut-companion quit`",
            ));
        }
        if !said {
            said = true;
            eprintln!("Waiting for the running Companion to finish its work...");
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Ok(())
}

/// How long an installation waits for the work of the one it replaces.
const WORK_ENDS: Duration = Duration::from_secs(60);

/// Remove the app, its registration and its private state. What the user made
/// with it, projects and renders, is theirs. So are the copies of projects from
/// before an agent changed them, which exist nowhere else: their folder is
/// returned when there is one.
pub async fn uninstall(config: &Config) -> io::Result<Option<PathBuf>> {
    stop_running(config).await;
    let home = home().ok_or_else(no_home)?;
    system::unregister(&home);
    system::remove(&home)?;
    remove_leftovers();
    once_let_go(|| remove_state(&config.state_dir)).await
}

/// Windows keeps a file from being removed while someone has it open: the
/// Companion that is just ending, or whatever looks for viruses.
async fn once_let_go<T>(attempt: impl Fn() -> io::Result<T>) -> io::Result<T> {
    let deadline = Instant::now() + LET_GO;
    loop {
        let result = attempt();
        if result.is_ok() || !cfg!(windows) || Instant::now() >= deadline {
            return result;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

const LET_GO: Duration = Duration::from_secs(10);

fn remove_state(state_dir: &Path) -> io::Result<Option<PathBuf>> {
    let gone = |result: io::Result<()>| match result {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    };
    let backups = state_dir.join(BACKUPS);
    // Empty folders are not worth a word.
    if !holds_a_file(&backups) {
        gone(std::fs::remove_dir_all(state_dir))?;
        return Ok(None);
    }
    for entry in std::fs::read_dir(state_dir)?.flatten() {
        let path = entry.path();
        if path != backups {
            gone(if path.is_dir() && !path.is_symlink() {
                std::fs::remove_dir_all(path)
            } else {
                std::fs::remove_file(path)
            })?;
        }
    }
    Ok(Some(backups))
}

fn holds_a_file(folder: &Path) -> bool {
    std::fs::read_dir(folder).into_iter().flatten().flatten().any(|entry| {
        let path = entry.path();
        if path.is_dir() { holds_a_file(&path) } else { true }
    })
}

/// Where `agent` keeps projects as they were before an agent changed them.
const BACKUPS: &str = "backups";

/// Politely, then wait for it to be gone.
pub async fn stop_running(config: &Config) -> bool {
    let client = match Client::find(config).await {
        Some(client) => client,
        // One that is just coming up holds the lock before it listens.
        None if instance::is_running(&config.state_dir) => {
            let Ok(client) = Client::find_started(config).await else { return false };
            client
        }
        None => return false,
    };
    let _ = client.post("/v1/control/quit", &json!({})).await;
    wait_until_gone(config).await;
    true
}

async fn wait_until_gone(config: &Config) {
    for _ in 0..100 {
        if !instance::is_running(&config.state_dir) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// The copy the system still knew to start while an interrupted swap left none
/// in place (`windows.rs`) puts itself there.
pub fn repair(config: &Config) {
    let missing = installed_exe().is_some_and(|exe| !exe.exists());
    let left = std::env::current_exe().is_ok_and(|exe| {
        let name = base_name(&exe);
        name.starts_with(".selfcut-companion") && name.ends_with(".old.exe")
    });
    if config.install && missing && left {
        let done = std::env::current_exe()
            .and_then(|exe| put(&exe))
            .and_then(|()| system::register(&home().ok_or_else(no_home)?));
        log!("repaired: {done:?}");
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leftovers_go_and_nothing_else_does() {
        let dir = tempfile::tempdir().unwrap();
        for target in ["selfcut-companion", "selfcut-companion.exe", "SelfCut Companion.app"] {
            let target = dir.path().join(target);
            std::fs::write(&target, b"it").unwrap();
            let kept =
                [target.with_file_name("other"), target.with_file_name(".selfcut-companion")];
            kept.iter().for_each(|path| std::fs::write(path, b"x").unwrap());
            for end in LEFTOVERS {
                let left = sibling(&target, &end[1..]);
                if end.ends_with("app") {
                    std::fs::create_dir_all(left.join("Contents/MacOS")).unwrap();
                } else {
                    std::fs::write(left, b"x").unwrap();
                }
            }
            remove_leftovers_of(&target);
            assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
            std::fs::remove_file(target).unwrap();
        }
    }

    #[test]
    fn the_backups_of_projects_outlive_the_app() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let backups = state.join(BACKUPS);
        std::fs::create_dir_all(state.join("tmp/x")).unwrap();
        std::fs::create_dir_all(backups.join("empty")).unwrap();
        assert_eq!(remove_state(&state).unwrap(), None);
        assert!(!state.exists());

        std::fs::create_dir_all(state.join("tmp/x")).unwrap();
        std::fs::create_dir_all(backups.join("p")).unwrap();
        std::fs::write(state.join("instance.json"), b"{}").unwrap();
        std::fs::write(backups.join("p/a.selfcut"), b"{}").unwrap();
        assert_eq!(remove_state(&state).unwrap(), Some(backups.clone()));
        assert_eq!(std::fs::read_dir(&state).unwrap().count(), 1);
        assert!(backups.join("p/a.selfcut").exists());
        assert_eq!(remove_state(&dir.path().join("never")).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_program_that_does_not_answer_is_not_waited_for() {
        let ask = |script: &str, limit| {
            ask(Command::new("/bin/sh").args(["-c", script]), Duration::from_millis(limit))
        };
        assert_eq!(ask("echo 1", 10_000).as_deref(), Some("1\n"));
        assert_eq!(ask("echo 1; exit 3", 10_000), None);
        let started = Instant::now();
        assert_eq!(ask("exec sleep 30", 200), None);
        // Nor one that leaves something behind which holds the pipe.
        assert_eq!(ask("sleep 5 & echo 1", 10_000), None);
        assert!(started.elapsed() < Duration::from_secs(4));
    }
}
