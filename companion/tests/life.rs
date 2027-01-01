//! The real binary: one instance, its commands, and settling in on Linux.
#![cfg(target_os = "linux")]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};

use common::{eventually, files};
use serde_json::Value;
use tempfile::TempDir;

struct Machine {
    dir: TempDir,
    port: u16,
}

/// Ends with the test, whether or not it got to stop it.
struct Running(Child);

/// Whatever was started for good on this machine.
impl Drop for Machine {
    fn drop(&mut self) {
        self.run(&["quit"]);
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

impl Machine {
    fn new() -> Self {
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        Self { dir: tempfile::tempdir().unwrap(), port }
    }

    fn home(&self) -> &Path {
        self.dir.path()
    }

    fn state(&self) -> PathBuf {
        self.home().join(".local/state/selfcut-companion")
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = self.program(env!("CARGO_BIN_EXE_selfcut-companion"));
        command.args(["--no-tray", "--port", &self.port.to_string()]).args(args);
        command
    }

    /// As the system hands it over: alone.
    fn link(&self, link: &str) -> Output {
        self.program(env!("CARGO_BIN_EXE_selfcut-companion")).arg(link).output().unwrap()
    }

    fn installed(&self) -> PathBuf {
        self.home().join(".local/bin/selfcut-companion")
    }

    fn version(&self) -> Option<String> {
        Some(self.instance()?["version"].as_str()?.to_owned())
    }

    fn program(&self, exe: impl AsRef<std::ffi::OsStr>) -> Command {
        let mut command = Command::new(exe);
        command.env("HOME", self.home());
        for name in ["STATE", "DATA", "CONFIG"] {
            command.env_remove(format!("XDG_{name}_HOME"));
        }
        for name in ["SELFCUT_STATE_DIR", "SELFCUT_FOLDER"] {
            command.env_remove(name);
        }
        command.stdin(Stdio::null());
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().unwrap()
    }

    fn instance(&self) -> Option<Value> {
        serde_json::from_slice(&std::fs::read(self.state().join("instance.json")).ok()?).ok()
    }

    async fn start(&self, args: &[&str]) -> Running {
        let child = self.command(args).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        let running = Running(child);
        eventually("it runs", || self.instance().is_some()).await;
        running
    }
}

#[tokio::test]
async fn there_is_one_and_the_second_hands_over_its_link() {
    let machine = Machine::new();
    assert!(!machine.run(&["status"]).status.success());
    assert!(machine.run(&["quit"]).status.success());

    let mut first = machine.start(&[]).await;
    let mode = |path: PathBuf| path.metadata().unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(machine.state()), 0o700);
    assert_eq!(mode(machine.state().join("instance.json")), 0o600);
    assert_eq!(machine.instance().unwrap()["pid"], first.0.id());
    // Nothing is created for someone who only looks.
    assert!(!machine.home().join("SelfCut").exists());

    let second = machine.link("selfcut://pair?code=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
    assert!(second.status.success(), "{second:?}");
    assert_eq!(machine.instance().unwrap()["pid"], first.0.id());
    assert!(!machine.link("selfcut://quit").status.success());
    // With a link, nothing else is even looked at.
    let evil = machine.run(&["--allow-origin", "https://evil.example", "selfcut://launch"]);
    assert_eq!(evil.status.code(), Some(2));

    let status = machine.run(&["status"]);
    let status: Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(status["platform"], "linux");
    assert_eq!(status["version"], env!("CARGO_PKG_VERSION"));

    let log = std::fs::read_to_string(machine.state().join("companion.log")).unwrap();
    let secret = machine.instance().unwrap()["secret"].as_str().unwrap().to_owned();
    assert!(!log.contains(&secret) && !log.contains("AAAA"), "{log}");

    assert!(machine.run(&["quit"]).status.success());
    assert!(first.0.wait().unwrap().success());
    assert!(machine.instance().is_none());
}

#[tokio::test]
async fn a_crash_does_not_keep_the_next_one_from_starting() {
    let machine = Machine::new();
    drop(machine.start(&[]).await);
    assert!(machine.instance().is_some());
    assert!(!machine.run(&["status"]).status.success());
    let mut next = machine.start(&[]).await;
    eventually("the new one is found", || {
        machine.instance().is_some_and(|it| it["pid"] == next.0.id())
    })
    .await;
    // Asked by the system, as at the end of the session.
    assert!(Command::new("kill").arg(next.0.id().to_string()).status().unwrap().success());
    assert!(next.0.wait().unwrap().success());
    assert!(machine.instance().is_none());
}

#[tokio::test]
async fn it_settles_in_without_a_word_and_leaves_without_a_trace() {
    let machine = Machine::new();
    let exe = machine.home().join(".local/bin/selfcut-companion");
    let desktop = machine.home().join(".local/share/applications/selfcut-companion.desktop");
    let list = machine.home().join(".config/mimeapps.list");
    let installed = machine.run(&["install"]);
    assert!(installed.status.success(), "{installed:?}");
    eventually("it runs", || machine.instance().is_some()).await;

    let version = Command::new(&exe).arg("version").output().unwrap();
    assert_eq!(version.stdout, format!("{}\n", env!("CARGO_PKG_VERSION")).into_bytes());
    let entry = std::fs::read_to_string(&desktop).unwrap();
    assert!(entry.contains(&format!("Exec={} %u\n", exe.display())), "{entry}");
    assert!(entry.contains("MimeType=x-scheme-handler/selfcut;\n"));
    let defaults = std::fs::read_to_string(&list).unwrap();
    assert!(defaults.contains("x-scheme-handler/selfcut=selfcut-companion.desktop"), "{defaults}");
    let status: Value = serde_json::from_slice(&machine.run(&["status"]).stdout).unwrap();
    assert_eq!(status["mcp"]["command"], exe.to_str().unwrap());
    // Over a running one, as an installer run twice does.
    assert!(machine.run(&["install"]).status.success());
    eventually("it runs", || machine.instance().is_some()).await;

    let film = machine.home().join("SelfCut/Renders/film.mp4");
    std::fs::create_dir_all(film.parent().unwrap()).unwrap();
    std::fs::write(&film, b"mine").unwrap();
    let removed = machine.run(&["uninstall"]);
    assert!(removed.status.success(), "{removed:?}");
    assert!(!exe.exists() && !desktop.exists() && !machine.state().exists());
    assert!(!std::fs::read_to_string(&list).unwrap_or_default().contains("selfcut"));
    assert_eq!(files(film.parent().unwrap()), ["film.mp4"]);
    assert!(machine.run(&["uninstall"]).status.success());
}

#[tokio::test]
async fn it_can_be_removed_the_moment_it_is_installed() {
    let machine = Machine::new();
    assert!(machine.run(&["install"]).status.success());
    // What `install` says is so by the time it says it.
    assert!(machine.run(&["status"]).status.success());
    let pid = machine.instance().unwrap()["pid"].to_string();
    assert!(machine.run(&["uninstall"]).status.success());
    assert!(!machine.state().exists());
    let alive = || Command::new("kill").args(["-0", &pid]).output().unwrap().status.success();
    eventually("it ends", || !alive()).await;
}

#[tokio::test]
async fn quitting_also_ends_one_that_is_just_coming_up() {
    let machine = Machine::new();
    let child = machine.command(&[]).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
    let mut running = Running(child);
    // From the lock on it is the Companion, though it does not answer yet.
    while !machine.state().join("pid").exists() {
        std::hint::spin_loop();
    }
    assert!(machine.run(&["quit"]).status.success());
    eventually("it ends", || running.0.try_wait().unwrap().is_some()).await;
}

#[tokio::test]
async fn uninstalling_keeps_the_projects_an_agent_changed() {
    let machine = Machine::new();
    assert!(machine.run(&["install"]).status.success());
    eventually("it runs", || machine.instance().is_some()).await;
    let backup = machine.state().join("backups/film/1.selfcut");
    std::fs::create_dir_all(backup.parent().unwrap()).unwrap();
    std::fs::write(&backup, b"before").unwrap();
    let removed = machine.run(&["uninstall"]);
    assert!(removed.status.success(), "{removed:?}");
    let said = String::from_utf8(removed.stdout).unwrap();
    assert!(said.contains(machine.state().join("backups").to_str().unwrap()), "{said}");
    assert_eq!(files(&machine.state()), ["backups"]);
    assert_eq!(std::fs::read(&backup).unwrap(), b"before");
}

#[tokio::test]
async fn installing_waits_for_an_export_and_does_not_kill_it() {
    let machine = Machine::new();
    let mut running = machine.start(&[]).await;
    let port = machine.instance().unwrap()["port"].as_u64().unwrap() as u16;
    let secret = machine.instance().unwrap()["secret"].as_str().unwrap().to_owned();
    // A call that is still being sent is work like any other, and lasts as long
    // as this wants it to.
    let page = common::pair(port, &secret).await;
    let export = common::begin_upload(port, &page).await;

    let refused = machine.command(&["install"]).env("SELFCUT_REHEARSAL", "1").output().unwrap();
    assert!(!refused.status.success());
    let said = String::from_utf8(refused.stderr).unwrap();
    assert!(said.contains("Install again when it is done"), "{said}");
    assert_eq!(machine.instance().unwrap()["pid"], running.0.id());

    let waiting = machine.command(&["install"]).stdout(Stdio::null()).spawn().unwrap();
    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    assert!(running.0.try_wait().unwrap().is_none());
    drop(export);
    assert!(waiting.wait_with_output().unwrap().status.success());
    assert!(running.0.wait().unwrap().success());
    eventually("the installed one runs", || machine.instance().is_some()).await;
    assert!(machine.run(&["quit"]).status.success());
}

/// A crash in the middle of an export, or the power going.
#[tokio::test]
async fn what_a_killed_export_wrote_is_gone_at_the_next_start() {
    let machine = Machine::new();
    let running = machine.start(&[]).await;
    let port = machine.instance().unwrap()["port"].as_u64().unwrap() as u16;
    let secret = machine.instance().unwrap()["secret"].as_str().unwrap().to_owned();
    let page = common::pair(port, &secret).await;
    let _export = common::begin_encode(port, &page).await;
    let renders = std::fs::read_dir(machine.home().join("SelfCut/Renders")).unwrap();
    assert_eq!(renders.count(), 1);
    drop(running);
    let _next = machine.start(&[]).await;
    let folder = machine.home().join("SelfCut/Renders");
    eventually("the draft is gone", || files(&folder).is_empty()).await;
}

/// Its ffmpeg outlives it for a moment, and may only then create the file.
#[tokio::test]
async fn nor_does_an_ffmpeg_left_behind_bring_it_back() {
    let machine = Machine::new();
    let slow = machine.home().join("ffmpeg");
    let script = "#!/bin/sh\ncase \"$*\" in *.part*) sleep 2;; esac\nexec ffmpeg \"$@\"\n";
    std::fs::write(&slow, script).unwrap();
    std::fs::set_permissions(&slow, std::fs::Permissions::from_mode(0o755)).unwrap();
    let running = machine.start(&["--ffmpeg", slow.to_str().unwrap()]).await;
    let port = machine.instance().unwrap()["port"].as_u64().unwrap() as u16;
    let secret = machine.instance().unwrap()["secret"].as_str().unwrap().to_owned();
    let page = common::pair(port, &secret).await;
    common::begin_encode(port, &page).await;
    drop(running);
    let _next = machine.start(&[]).await;
    // By then that ffmpeg has started, found its input closed, and ended.
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    let folder = machine.home().join("SelfCut/Renders");
    eventually("it is gone for good", || files(&folder).is_empty()).await;
}

/// Releases that crash, hang, and work, one after the other, on a machine that
/// updates itself.
#[tokio::test]
async fn a_bad_release_is_taken_back_and_not_tried_again() {
    use selfcut_companion::rehearsal;
    let machine = Machine::new();
    let releases = common::Releases::start();
    assert!(machine.run(&["install"]).status.success());
    eventually("it runs", || machine.instance().is_some()).await;
    let original = std::fs::read(machine.installed()).unwrap();
    let ours = env!("CARGO_PKG_VERSION");
    let installed = |args: &[&str]| {
        let mut command = machine.program(machine.installed());
        command.args(["--no-tray", "--port", &machine.port.to_string()]).args(args);
        command.env("SELFCUT_REHEARSAL", &releases.base);
        command
    };
    let state =
        |name: &str| std::fs::read_to_string(machine.state().join(name)).unwrap_or_default();
    for (version, fails) in [("99.0.0", "crash"), ("99.0.1", "hang")] {
        assert!(machine.run(&["quit"]).status.success());
        let line = rehearsal::line(version, fails);
        releases.publish(version, [&*original, line.as_bytes()].concat());
        if fails == "crash" {
            // Installed while nothing runs, so nobody watches it start. It gets
            // two chances, and at the third start it gives its place back.
            assert!(installed(&["update"]).status().unwrap().success());
            assert!(std::fs::read(machine.installed()).unwrap() != original);
            for _ in 0..2 {
                assert!(!installed(&[]).status().unwrap().success());
            }
        }
        let _first = Running(installed(&[]).spawn().unwrap());
        eventually("it is taken back", || {
            state("update.json").contains(&format!("{version}\"]")) && machine.version().is_some()
        })
        .await;
        assert_eq!(machine.version().unwrap(), ours);
        assert!(std::fs::read(machine.installed()).unwrap() == original);
        let again = installed(&["update"]).output().unwrap();
        let said = String::from_utf8(again.stdout).unwrap();
        assert!(said.contains("is the latest"), "{said}");
    }

    assert!(machine.run(&["quit"]).status.success());
    let line = rehearsal::line("99.0.2", "");
    releases.publish("99.0.2", [&*original, line.as_bytes()].concat());
    let left = machine.installed().with_file_name(".selfcut-companion.0123456789ab.new");
    std::fs::write(&left, b"interrupted").unwrap();
    let _first = Running(installed(&[]).spawn().unwrap());
    eventually("it is trusted", || {
        machine.version().as_deref() == Some("99.0.2") && !machine.state().join("previous").exists()
    })
    .await;
    assert!(!left.exists());
    assert!(state("update.json").contains("\"trial\":null"));
    assert!(machine.run(&["quit"]).status.success());
}

/// Started by the link of a page, as in life. Alone on its ports would be too
/// much to ask, so it is found through its state folder.
#[tokio::test]
async fn it_closes_with_the_editor_and_not_before() {
    let machine = Machine::new();
    let opened = |args: &[&str]| {
        let mut command = machine.program(env!("CARGO_BIN_EXE_selfcut-companion"));
        command.args(args).env("SELFCUT_REHEARSAL", "http://127.0.0.1:9");
        // No icon on the desktop of whoever runs this.
        command.env("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent");
        Running(command.spawn().unwrap())
    };
    let ended = |running: &mut Running| running.0.try_wait().unwrap();
    let second = std::time::Duration::from_secs(1);

    let mut running = opened(&["selfcut://launch"]);
    eventually("it runs", || machine.instance().is_some()).await;
    let port = machine.instance().unwrap()["port"].as_u64().unwrap() as u16;
    let secret = machine.instance().unwrap()["secret"].as_str().unwrap().to_owned();
    let page = common::pair(port, &secret).await;
    let tab = common::connect_tab(port, &page).await;
    // Past the 12 s a page gets to arrive, at a tenth of the real patience.
    tokio::time::sleep(14 * second).await;
    assert!(ended(&mut running).is_none(), "a tab is open");

    // A reload.
    drop(tab);
    tokio::time::sleep(second / 4).await;
    let tab = common::connect_tab(port, &page).await;
    tokio::time::sleep(4 * second).await;
    assert!(ended(&mut running).is_none(), "the tab came back");

    // An upload outlives its tab: that is work, and is not cut short here.
    let upload = common::begin_upload(port, &page).await;
    drop(tab);
    tokio::time::sleep(4 * second).await;
    assert!(ended(&mut running).is_none(), "something is still being sent");
    drop(upload);
    eventually("it closes", || ended(&mut running).is_some()).await;
    assert!(ended(&mut running).unwrap().success());
    assert!(machine.instance().is_none());

    // Once a tab came, the time it had to arrive no longer holds anything back.
    let mut running = opened(&["selfcut://launch"]);
    eventually("it runs", || machine.instance().is_some()).await;
    let port = machine.instance().unwrap()["port"].as_u64().unwrap() as u16;
    drop(common::connect_tab(port, &page).await);
    tokio::time::sleep(3 * second).await;
    assert!(ended(&mut running).is_some(), "the tab left");

    // Nobody came after all.
    let mut running = opened(&["selfcut://launch"]);
    eventually("it closes", || ended(&mut running).is_some()).await;

    // By hand, or by an agent: it was not opened for the editor.
    let mut running = opened(&[]);
    tokio::time::sleep(14 * second).await;
    assert!(ended(&mut running).is_none(), "it was not opened by a page");
}
