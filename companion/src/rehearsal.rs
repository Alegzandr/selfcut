//! What tests make of a debug build: a copy of it with a line at its end is
//! another version, and may fail in the ways a bad release would. Release
//! builds carry none of this.

use std::io::{Read, Seek, SeekFrom};
use std::sync::LazyLock;
use std::time::Duration;

use crate::config;

const MARK: &str = "\nselfcut-rehearsal ";

struct Part {
    version: String,
    fails: Option<String>,
}

static PART: LazyLock<Option<Part>> = LazyLock::new(|| {
    let mut exe = std::fs::File::open(std::env::current_exe().ok()?).ok()?;
    exe.seek(SeekFrom::End(-64)).ok()?;
    let mut end = Vec::new();
    exe.read_to_end(&mut end).ok()?;
    let end = String::from_utf8_lossy(&end).into_owned();
    let mut words = end.rsplit_once(MARK)?.1.split_whitespace().map(str::to_owned);
    Some(Part { version: words.next()?, fails: words.next() })
});

/// What to append to a copy of this binary.
pub fn line(version: &str, fails: &str) -> String {
    format!("{:>64}{MARK}{version} {fails}\n", "")
}

pub fn version() -> &'static str {
    PART.as_ref().map_or(config::VERSION, |part| &part.version)
}

/// Where a release would crash, hang, or fail its own test.
pub fn at(moment: &str) {
    match PART.as_ref().and_then(|part| part.fails.as_deref()) {
        Some("crash") if moment == "start" => std::process::exit(101),
        Some("hang") if moment == "start" => std::thread::sleep(Duration::from_secs(120)),
        Some("hang-test") if moment == "test" => std::thread::sleep(Duration::from_secs(120)),
        _ => {}
    }
}

/// Where a test publishes, in place of GitHub.
pub fn releases() -> Option<String> {
    std::env::var("SELFCUT_REHEARSAL").ok()
}

/// A tenth of the patience of the real thing.
pub fn shorter(time: Duration) -> Duration {
    if releases().is_some() { time / 10 } else { time }
}
