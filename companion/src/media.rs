//! The files pages may fetch from `/v1/media/:id`, and where sources were last
//! seen: a project file names its sources but never says where they are.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::error::{ApiError, Result};
use crate::files::Files;
use crate::log;
use crate::util::{base_name, lock, now_ms, random_id, to_ms, write_private};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub media_id: String,
    pub name: String,
    pub size: u64,
    /// Milliseconds since the epoch, like `File.lastModified`.
    pub last_modified: i64,
}

/// Enough for years of projects, few enough to rewrite without thinking.
const REMEMBERED: usize = 2_000;

/// Copies through FAT or a zip round a date to two seconds.
const DATE_TOLERANCE_MS: i64 = 2_000;

#[derive(Clone)]
pub struct Media(Arc<Inner>);

struct Inner {
    files: Files,
    store: PathBuf,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    served: HashMap<String, Served>,
    seen: Vec<Seen>,
}

#[derive(Clone)]
struct Served {
    path: PathBuf,
    item: MediaItem,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Seen {
    path: PathBuf,
    name: String,
    size: u64,
    last_modified: i64,
    at: i64,
}

impl Media {
    pub fn new(files: Files, state_dir: &Path) -> Self {
        let store = state_dir.join("sources.json");
        let seen = std::fs::read(&store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let state = Mutex::new(State { seen, ..Default::default() });
        Self(Arc::new(Inner { files, store, state }))
    }

    /// Make a file available to pages, and remember where it is. The caller has
    /// already put `path` through the jail. The same unchanged file keeps its id.
    pub fn register(&self, path: &Path) -> Result<MediaItem> {
        let (size, last_modified) = stat(path).ok_or_else(|| {
            ApiError::not_found(format!("{} is no longer there.", base_name(path)))
        })?;
        let mut state = lock(&self.0.state);
        let known = state.served.values().find(|served| {
            served.path == path
                && served.item.size == size
                && served.item.last_modified == last_modified
        });
        if let Some(served) = known {
            return Ok(served.item.clone());
        }
        let name = base_name(path);
        let item = MediaItem { media_id: random_id(), name: name.clone(), size, last_modified };
        let served = Served { path: path.to_owned(), item: item.clone() };
        state.served.insert(item.media_id.clone(), served);
        state.seen.retain(|seen| seen.path != path);
        let excess = (state.seen.len() + 1).saturating_sub(REMEMBERED);
        state.seen.drain(..excess);
        state.seen.push(Seen { path: path.to_owned(), name, size, last_modified, at: now_ms() });
        if let Ok(bytes) = serde_json::to_vec(&state.seen)
            && let Err(err) = write_private(&self.0.store, &bytes)
        {
            log!("sources not remembered: {err}");
        }
        Ok(item)
    }

    pub fn path_of(&self, media_id: &str) -> Option<PathBuf> {
        lock(&self.0.state).served.get(media_id).map(|served| served.path.clone())
    }

    /// The file behind an id, provided it is still the one that was announced:
    /// a page holds on to what it read of it.
    pub fn open(&self, media_id: &str) -> Result<(PathBuf, MediaItem)> {
        let served = lock(&self.0.state).served.get(media_id).cloned();
        let served = served.ok_or_else(|| ApiError::not_found("Unknown media."))?;
        match stat(&served.path) {
            None => Err(ApiError::not_found(format!("{} is no longer there.", served.item.name))),
            Some(now) if now != (served.item.size, served.item.last_modified) => {
                Err(ApiError::new(
                    "media_changed",
                    format!("{} changed on disk since it was opened.", served.item.name),
                )
                .status(409))
            }
            Some(_) => Ok((served.path, served.item)),
        }
    }

    /// Remembered location of a source, by name + size + date, then `near`:
    /// the directory of the project that references it, and those just below.
    pub fn locate(
        &self,
        name: &str,
        size: u64,
        last_modified: i64,
        near: Option<&Path>,
    ) -> Option<PathBuf> {
        let allowed = |path: &Path| {
            let real = self.0.files.read_path(path.to_str()?).ok()?;
            stat(&real).is_some_and(|(found, _)| found == size).then_some(real)
        };
        let mut remembered: Vec<_> = lock(&self.0.state)
            .seen
            .iter()
            .filter(|seen| {
                seen.name == name
                    && seen.size == size
                    && (seen.last_modified - last_modified).abs() <= DATE_TOLERANCE_MS
            })
            .map(|seen| (seen.at, seen.path.clone()))
            .collect();
        remembered.sort();
        if let Some(path) = remembered.iter().rev().find_map(|(_, path)| allowed(path)) {
            return Some(path);
        }
        // A name out of a project file is not to be trusted with a separator.
        if Path::new(name).file_name() != Some(name.as_ref()) {
            return None;
        }
        // Next to the project a copy counts, and a copy may carry a new date.
        let near = near?;
        allowed(&near.join(name)).or_else(|| {
            let folders = std::fs::read_dir(near).ok()?.flatten().take(500);
            folders
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .find_map(|entry| allowed(&entry.path().join(name)))
        })
    }
}

/// Size and date of a regular file.
fn stat(path: &Path) -> Option<(u64, i64)> {
    let meta = std::fs::metadata(path).ok().filter(|meta| meta.is_file())?;
    Some((meta.len(), meta.modified().map(to_ms).unwrap_or_default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Config;

    fn media(dir: &Path) -> Media {
        let config = Config::isolated(dir);
        std::fs::create_dir_all(&config.state_dir).unwrap();
        Media::new(Files::new(&config), &config.state_dir)
    }

    #[test]
    fn a_file_keeps_its_id_until_it_changes() {
        let dir = tempfile::tempdir().unwrap();
        let media = media(dir.path());
        let path = dir.path().join("a.mp4");
        std::fs::write(&path, b"one").unwrap();
        let first = media.register(&path).unwrap();
        assert_eq!(media.register(&path).unwrap(), first);
        assert_eq!(media.path_of(&first.media_id).unwrap(), path);
        assert!(media.open(&first.media_id).is_ok());
        std::fs::write(&path, b"longer").unwrap();
        assert_eq!(media.open(&first.media_id).unwrap_err().code, "media_changed");
        assert_ne!(media.register(&path).unwrap().media_id, first.media_id);
    }

    #[test]
    fn sources_are_found_again_after_a_restart_or_next_to_the_project() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::files::canonical(dir.path()).unwrap();
        let path = root.join("a.mp4");
        std::fs::write(&path, b"one").unwrap();
        let item = media(&root).register(&path).unwrap();
        let media = media(&root);
        assert_eq!(media.locate("a.mp4", 3, item.last_modified, None), Some(path.clone()));
        assert_eq!(media.locate("a.mp4", 4, item.last_modified, None), None);
        assert_eq!(media.locate("a.mp4", 3, item.last_modified + 60_000, None), None);

        let moved = root.join("project/rushes");
        std::fs::create_dir_all(&moved).unwrap();
        std::fs::rename(&path, moved.join("a.mp4")).unwrap();
        let near = root.join("project");
        assert_eq!(media.locate("a.mp4", 3, 0, Some(&near)), Some(moved.join("a.mp4")));
        assert_eq!(media.locate("../a.mp4", 3, 0, Some(&moved)), None);
    }

    #[test]
    fn a_remembered_file_outside_the_jail_stays_unfound() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        std::fs::create_dir_all(&home).unwrap();
        let media = media(&home);
        let outside = dir.path().join("a.mp4");
        std::fs::write(&outside, b"one").unwrap();
        let item = media.register(&outside).unwrap();
        assert_eq!(media.locate("a.mp4", 3, item.last_modified, None), None);
    }
}
