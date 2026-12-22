//! Settling in for real, on the machine this runs on: the user's own
//! application folder, registry or LaunchServices. That is no business of
//! `cargo test`, so CI asks for it, on machines it throws away:
//!
//! `cargo test --test system -- --ignored`
#![cfg(any(windows, target_os = "macos"))]

mod common;

use std::process::{Command, Output};

use common::eventually;
use selfcut_companion::install::{installed_exe, version_of};
use selfcut_companion::update::Version;
use serde_json::Value;

fn companion(args: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_selfcut-companion"));
    command.args(["--no-tray"]).args(args).output().unwrap()
}

fn status() -> Option<Value> {
    serde_json::from_slice(&companion(&["status"]).stdout).ok()
}

/// What the system would start for a link.
#[cfg(windows)]
fn handler() -> String {
    let key = r"HKCU\Software\Classes\selfcut\shell\open\command";
    let output = Command::new("reg").args(["query", key, "/ve"]).output().unwrap();
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[cfg(target_os = "macos")]
fn handler() -> String {
    let lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/\
                      LaunchServices.framework/Support/lsregister";
    let output = Command::new(lsregister).arg("-dump").output().unwrap();
    let dump = String::from_utf8_lossy(&output.stdout).into_owned();
    // One paragraph per bundle, between lines of dashes.
    let ours = |part: &&str| part.contains("selfcut:") && part.contains("SelfCut Companion.app");
    dump.split("--------").find(ours).unwrap_or_default().to_owned()
}

#[tokio::test]
#[ignore = "changes the machine it runs on"]
async fn it_settles_in_and_leaves() {
    let exe = installed_exe().unwrap();
    let installed = companion(&["install"]);
    assert!(installed.status.success(), "{installed:?}");
    assert_eq!(version_of(&exe), Some(Version::current()));
    eventually("it runs", || status().is_some()).await;
    assert_eq!(status().unwrap()["mcp"]["command"], exe.to_str().unwrap());
    let found = handler();
    #[cfg(windows)]
    assert!(found.contains(&format!("\"{}\" \"%1\"", exe.display())), "{found}");
    #[cfg(target_os = "macos")]
    assert!(!found.is_empty(), "no bundle takes selfcut links");
    // Over a running one, whose file cannot simply be written to.
    let again = companion(&["install"]);
    assert!(again.status.success(), "{again:?}");

    // As the system does it: the installed copy, which cannot delete itself.
    let removed = Command::new(&exe).arg("uninstall").output().unwrap();
    assert!(removed.status.success(), "{removed:?}");
    eventually("it is gone", || !exe.exists()).await;
    assert!(status().is_none());
    #[cfg(windows)]
    assert!(!handler().contains("selfcut-companion"));
}
