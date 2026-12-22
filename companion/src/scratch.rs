//! Temporary folders for the files of a job. They live in the state directory,
//! which only one Companion uses at a time, so whatever a crash left behind is
//! known to be garbage at the next start.

use std::io;
use std::path::{Path, PathBuf};

use crate::util::{private_dir, random_id};

pub struct Scratch(PathBuf);

fn parent(state_dir: &Path) -> PathBuf {
    state_dir.join("tmp")
}

impl Scratch {
    pub fn new(state_dir: &Path) -> io::Result<Self> {
        let path = parent(state_dir).join(random_id());
        private_dir(&path)?;
        Ok(Self(path))
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // On Windows a process that was just killed can hold its files for a
        // moment more. What cannot go now goes at the next start.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Only for the process holding the instance lock.
pub fn purge(state_dir: &Path) {
    let _ = std::fs::remove_dir_all(parent(state_dir));
}
