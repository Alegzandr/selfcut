//! One Companion per user, and how the others find it.
//!
//! The lock says whether one is running, the file next to it how to reach it.
//! The lock is what counts: a file left by a crash names a port that may since
//! belong to anyone, and the secret in it must not be offered around.

use std::fs::{File, OpenOptions, TryLockError};
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::util::write_private;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Instance {
    pub port: u16,
    pub secret: String,
    pub version: String,
    pub pid: u32,
}

/// Held for as long as this process is the Companion. The system releases it,
/// however the process ends.
pub struct Lock {
    _file: File,
    record: PathBuf,
}

fn lock_file(state_dir: &Path) -> io::Result<File> {
    OpenOptions::new().create(true).truncate(false).write(true).open(state_dir.join("lock"))
}

fn record(state_dir: &Path) -> PathBuf {
    state_dir.join("instance.json")
}

/// `None` when another Companion is running.
pub fn acquire(state_dir: &Path) -> io::Result<Option<Lock>> {
    let file = lock_file(state_dir)?;
    match file.try_lock() {
        Ok(()) => {
            let record = record(state_dir);
            let _ = std::fs::remove_file(&record);
            Ok(Some(Lock { _file: file, record }))
        }
        Err(TryLockError::WouldBlock) => Ok(None),
        Err(TryLockError::Error(err)) => Err(err),
    }
}

pub fn is_running(state_dir: &Path) -> bool {
    // Shared, so that two processes asking at once do not see each other.
    lock_file(state_dir)
        .is_ok_and(|file| matches!(file.try_lock_shared(), Err(TryLockError::WouldBlock)))
}

/// The running Companion, once it listens.
pub fn find(state_dir: &Path) -> Option<Instance> {
    if !is_running(state_dir) {
        return None;
    }
    serde_json::from_slice(&std::fs::read(record(state_dir)).ok()?).ok()
}

impl Lock {
    pub fn publish(&self, instance: &Instance) -> io::Result<()> {
        write_private(&self.record, &serde_json::to_vec(instance)?)
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.record);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_is_one_and_the_others_find_it() {
        let dir = tempfile::tempdir().unwrap();
        assert!(find(dir.path()).is_none());
        let lock = acquire(dir.path()).unwrap().unwrap();
        assert!(acquire(dir.path()).unwrap().is_none());
        assert!(find(dir.path()).is_none());
        let instance = Instance { port: 5, secret: "s".into(), version: "1.0.0".into(), pid: 1 };
        lock.publish(&instance).unwrap();
        assert_eq!(find(dir.path()).unwrap().port, 5);

        // After a crash the file is still there, and means nothing.
        let left = std::fs::read(record(dir.path())).unwrap();
        drop(lock);
        std::fs::write(record(dir.path()), left).unwrap();
        assert!(find(dir.path()).is_none());
        assert!(acquire(dir.path()).unwrap().is_some());
        assert!(!record(dir.path()).exists());
    }
}
