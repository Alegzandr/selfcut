//! A new version is on trial until it has run here for a while. The one before
//! is kept until then, comes back when the new one does not make it, and that
//! version is then left alone: a bad release must not cost anyone the app, nor
//! be installed again twice a day.

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::client::Client;
use crate::config::{self, Config};
use crate::update::Version;
use crate::util::{private_dir, sibling, write_private};
use crate::{install, instance, log, platform};

/// How long it has to run, answering, to be trusted.
pub const LASTS: Duration = Duration::from_secs(30);
/// How long the version before waits for the new one to answer.
const ANSWERS: Duration = Duration::from_secs(60);
/// Starts that ended before `LASTS`. One may be the machine being turned off.
const CHANCES: u32 = 2;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Record {
    trial: Option<Trial>,
    /// Versions that were taken back.
    refused: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Trial {
    version: String,
    starts: u32,
}

fn file(state_dir: &Path) -> PathBuf {
    state_dir.join("update.json")
}

/// The executable that worked. Alone, whatever the system wraps it in.
fn previous(state_dir: &Path) -> PathBuf {
    state_dir.join("previous").join(format!("selfcut-companion{}", std::env::consts::EXE_SUFFIX))
}

fn read(state_dir: &Path) -> Record {
    let bytes = std::fs::read(file(state_dir)).unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write(state_dir: &Path, record: &Record) -> io::Result<()> {
    write_private(&file(state_dir), &serde_json::to_vec(record)?)
}

/// The version on trial, whether or not it has started yet.
pub fn version(state_dir: &Path) -> Option<Version> {
    Version::parse(&read(state_dir).trial?.version)
}

pub fn is_refused(state_dir: &Path, version: Version) -> bool {
    read(state_dir).refused.contains(&version.to_string())
}

/// Before `version` takes the place of what is installed, which is kept.
pub fn begin(state_dir: &Path, version: Version) -> io::Result<()> {
    let mut record = read(state_dir);
    let kept = previous(state_dir);
    // One that has not proved itself either is no version to come back to.
    if (record.trial.is_none() || !kept.exists())
        && let Some(exe) = install::installed_exe().filter(|exe| exe.exists())
    {
        private_dir(kept.parent().expect("has one"))?;
        let temp = sibling(&kept, "new");
        std::fs::copy(exe, &temp).and_then(|_| std::fs::rename(&temp, &kept)).inspect_err(
            |_| {
                let _ = std::fs::remove_file(&temp);
            },
        )?;
    }
    record.trial = Some(Trial { version: version.to_string(), starts: 0 });
    write(state_dir, &record)
}

/// The trial is over, one way or the other, or never took place.
pub fn end(state_dir: &Path) {
    let mut record = read(state_dir);
    if record.trial.take().is_some()
        && let Err(err) = write(state_dir, &record)
    {
        log!("trial not closed: {err}");
        return;
    }
    let _ = std::fs::remove_dir_all(state_dir.join("previous"));
}

/// The version that says it is ending was asked to, so it did work. What it may
/// have installed meanwhile has yet to show that.
pub fn end_of_own(state_dir: &Path) {
    if version(state_dir) == Some(Version::current()) {
        end(state_dir);
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Start {
    Trusted,
    OnTrial,
    /// It was given its chances.
    Failed,
}

/// Said by the installed copy as it starts.
pub fn start(state_dir: &Path) -> Start {
    let mut record = read(state_dir);
    let Some(trial) = &mut record.trial else { return Start::Trusted };
    if trial.version != config::version() {
        // Interrupted before the swap, or replaced by hand since.
        end(state_dir);
        return Start::Trusted;
    }
    if trial.starts >= CHANCES {
        return Start::Failed;
    }
    trial.starts += 1;
    if let Err(err) = write(state_dir, &record) {
        log!("trial not counted: {err}");
    }
    Start::OnTrial
}

/// Back to the version before, for good as far as this one is concerned.
pub fn take_back(state_dir: &Path) -> io::Result<()> {
    let mut record = read(state_dir);
    let Some(trial) = record.trial.take() else { return Ok(()) };
    install::put(&previous(state_dir))?;
    log!("version {} does not work here: back to the one before", trial.version);
    record.refused.push(trial.version);
    write(state_dir, &record)?;
    let _ = std::fs::remove_dir_all(state_dir.join("previous"));
    Ok(())
}

/// The last thing the version before does, once it has started the new one:
/// make sure that something runs in the end.
pub async fn watch(config: &Config) {
    let state_dir = &config.state_dir;
    let Some(expected) = version(state_dir) else { return };
    let deadline = tokio::time::Instant::now() + config::patience(ANSWERS);
    while tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let answers = Client::find(config)
            .await
            .is_some_and(|client| Version::parse(&client.version) == Some(expected));
        // Or it ended its trial by itself meanwhile.
        if answers || version(state_dir) != Some(expected) {
            return;
        }
    }
    log!("version {expected} does not answer");
    // Whoever holds the lock is that version, stuck.
    if let Some(pid) = instance::holder(state_dir) {
        platform::kill(pid);
        for _ in 0..50 {
            if !instance::is_running(state_dir) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
    if let Err(err) = take_back(state_dir).and_then(|()| install::launch(config)) {
        log!("not back to the version before: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_trial_counts_its_starts_and_ends() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        assert_eq!(start(state), Start::Trusted);
        let this = Version::current();
        begin(state, this).unwrap();
        assert_eq!(version(state), Some(this));
        assert_eq!(start(state), Start::OnTrial);
        assert_eq!(start(state), Start::OnTrial);
        assert_eq!(start(state), Start::Failed);
        end(state);
        assert_eq!((start(state), version(state)), (Start::Trusted, None));
        assert!(!is_refused(state, this));

        // Never swapped in: the one that runs is still the one before.
        begin(state, Version::parse("99.0.0").unwrap()).unwrap();
        assert_eq!(start(state), Start::Trusted);
        assert_eq!(version(state), None);
    }
}
