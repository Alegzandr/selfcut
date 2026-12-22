//! One small log file in the state directory, for support.
//!
//! What goes in: events, error codes, base names. Never a token, a link, a
//! project's content or the path of someone's footage.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::util::{lock, now_ms};

const MAX_BYTES: u64 = 512 * 1024;

struct Log {
    path: PathBuf,
    file: File,
    size: u64,
}

static LOG: OnceLock<Mutex<Log>> = OnceLock::new();

pub fn path(state_dir: &Path) -> PathBuf {
    state_dir.join("companion.log")
}

/// From here on `log!` lines are kept. Without it they go nowhere, which is
/// what the short support commands want.
pub fn init(state_dir: &Path) {
    let path = path(state_dir);
    if let Ok(log) = Log::open(path) {
        let _ = LOG.set(Mutex::new(log));
    }
}

pub fn write(line: std::fmt::Arguments<'_>) {
    if let Some(log) = LOG.get() {
        lock(log).line(line);
    }
}

#[macro_export]
macro_rules! log {
    ($($arg:tt)*) => { $crate::log::write(format_args!($($arg)*)) };
}

impl Log {
    fn open(path: PathBuf) -> std::io::Result<Self> {
        let mut options = OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(&path)?;
        let size = file.metadata()?.len();
        Ok(Self { path, file, size })
    }

    fn line(&mut self, line: std::fmt::Arguments<'_>) {
        if self.size > MAX_BYTES {
            // One generation back is enough to see what led to a restart.
            let _ = std::fs::rename(&self.path, self.path.with_extension("log.1"));
            if let Ok(fresh) = Self::open(self.path.clone()) {
                *self = fresh;
            }
        }
        let text = format!("{} {line}\n", timestamp(now_ms()));
        if self.file.write_all(text.as_bytes()).is_ok() {
            self.size += text.len() as u64;
        }
    }
}

/// UTC, ISO 8601. Civil date from day count after Howard Hinnant's algorithm,
/// which is less than a date crate for one line of log.
pub(crate) fn timestamp(ms: i64) -> String {
    let (days, ms) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    let s = ms / 1000;
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", s / 3600, s / 60 % 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_civil() {
        assert_eq!(timestamp(0), "1970-01-01T00:00:00Z");
        assert_eq!(timestamp(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(timestamp(1_798_761_599_000), "2026-12-31T23:59:59Z");
    }

    #[test]
    fn it_rotates_instead_of_growing() {
        let dir = tempfile::tempdir().unwrap();
        let mut log = Log::open(path(dir.path())).unwrap();
        let line = "x".repeat(1000);
        for _ in 0..1200 {
            log.line(format_args!("{line}"));
        }
        assert!(log.size <= MAX_BYTES + 2000);
        assert!(dir.path().join("companion.log.1").exists());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
