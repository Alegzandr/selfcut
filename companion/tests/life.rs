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
        let mut command = Command::new(env!("CARGO_BIN_EXE_selfcut-companion"));
        command.args(["--no-tray", "--port", &self.port.to_string()]).args(args);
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

    let mut first = machine.start(&["selfcut://launch"]).await;
    let mode = |path: PathBuf| path.metadata().unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(machine.state()), 0o700);
    assert_eq!(mode(machine.state().join("instance.json")), 0o600);
    assert_eq!(machine.instance().unwrap()["pid"], first.0.id());
    // Nothing is created for someone who only looks.
    assert!(!machine.home().join("SelfCut").exists());

    let second = machine.run(&["selfcut://pair?code=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]);
    assert!(second.status.success(), "{second:?}");
    assert_eq!(machine.instance().unwrap()["pid"], first.0.id());
    assert!(!machine.run(&["selfcut://quit"]).status.success());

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
    eventually("the new one is found", || machine.instance().unwrap()["pid"] == next.0.id()).await;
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
