//! The files pages may fetch from `/v1/media/:id`, and where sources were last
//! seen: a project file names its sources but never says where they are.

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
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

/// Folders looked into below the one of a project, and names read in all of
/// them. A project sits next to its footage, not on top of an archive.
const NEARBY_FOLDERS: usize = 500;
const NEARBY_NAMES: usize = 50_000;

#[derive(Clone)]
pub struct Media {
    files: Files,
    shared: Arc<Shared>,
}

struct Shared {
    store: PathBuf,
    state: Mutex<State>,
}

/// A source as a project names it.
#[derive(Clone, Copy)]
pub struct Wanted<'a> {
    pub name: &'a str,
    pub size: u64,
    pub last_modified: i64,
}

#[derive(Default)]
struct State {
    served: HashMap<String, Served>,
    /// The latest id of each file.
    ids: HashMap<PathBuf, String>,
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
        Self { files, shared: Arc::new(Shared { store, state }) }
    }

    /// The same files and the same memory, for someone allowed other folders.
    pub fn within(&self, files: Files) -> Self {
        Self { files, shared: self.shared.clone() }
    }

    /// Make a file available to pages, and remember where it is. The caller has
    /// already put `path` through the jail. The same unchanged file keeps its id.
    pub fn register(&self, path: &Path) -> Result<MediaItem> {
        let item = self.register_all(&[path.to_owned()]).pop().flatten();
        item.ok_or_else(|| ApiError::not_found(format!("{} is no longer there.", base_name(path))))
    }

    /// Same, for a whole project at once. `None` for a file that is gone.
    pub fn register_all(&self, paths: &[PathBuf]) -> Vec<Option<MediaItem>> {
        let found: Vec<_> = paths.iter().map(|path| stat(path)).collect();
        let mut state = lock(&self.shared.state);
        let state = &mut *state;
        let mut fresh = Vec::new();
        let register = |(path, found): (&PathBuf, Option<(u64, i64)>)| {
            let (size, last_modified) = found?;
            let known = state.ids.get(path).and_then(|id| state.served.get(id));
            if let Some(Served { item, .. }) = known
                && (item.size, item.last_modified) == (size, last_modified)
            {
                return Some(item.clone());
            }
            let name = base_name(path);
            let item = MediaItem { media_id: random_id(), name, size, last_modified };
            state.ids.insert(path.clone(), item.media_id.clone());
            let served = Served { path: path.clone(), item: item.clone() };
            state.served.insert(item.media_id.clone(), served);
            let (path, name) = (path.clone(), item.name.clone());
            fresh.push(Seen { path, name, size, last_modified, at: now_ms() });
            Some(item)
        };
        let items = paths.iter().zip(found).map(register).collect();
        if fresh.is_empty() {
            return items;
        }
        let again: HashSet<PathBuf> = fresh.iter().map(|seen| seen.path.clone()).collect();
        state.seen.retain(|seen| !again.contains(&seen.path));
        state.seen.extend(fresh);
        let excess = state.seen.len().saturating_sub(REMEMBERED);
        state.seen.drain(..excess);
        if let Ok(bytes) = serde_json::to_vec(&state.seen)
            && let Err(err) = write_private(&self.shared.store, &bytes)
        {
            log!("sources not remembered: {err}");
        }
        items
    }

    /// Whether this existing file is one that a project was seen to use, in this
    /// run or an earlier one, under this name or another. Blocking.
    pub fn is_source(&self, path: &Path) -> bool {
        let Ok(target) = std::fs::metadata(path) else { return false };
        let known: HashSet<PathBuf> = {
            let state = lock(&self.shared.state);
            let served = state.ids.keys();
            served.chain(state.seen.iter().map(|seen| &seen.path)).cloned().collect()
        };
        known.contains(path) || known.iter().any(|known| same_file(known, path, &target))
    }

    pub fn path_of(&self, media_id: &str) -> Option<PathBuf> {
        lock(&self.shared.state).served.get(media_id).map(|served| served.path.clone())
    }

    /// The file behind an id, provided it is still the one that was announced:
    /// a page holds on to what it read of it.
    pub fn open(&self, media_id: &str) -> Result<(PathBuf, MediaItem)> {
        let served = lock(&self.shared.state).served.get(media_id).cloned();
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

    /// Where sources are, by name + size + date as remembered, then `near`: the
    /// directory of the project that references them, and those just below.
    /// Blocking, and bounded however many are wanted.
    pub fn locate(&self, wanted: &[Wanted], near: Option<&Path>) -> Vec<Option<PathBuf>> {
        let allowed = |path: &Path, size: u64| {
            let real = self.files.read_path(path.to_str()?).ok()?;
            stat(&real).is_some_and(|(found, _)| found == size).then_some(real)
        };
        let names: HashSet<&str> = wanted.iter().map(|wanted| wanted.name).collect();
        let mut remembered: HashMap<String, Vec<Seen>> = HashMap::new();
        for seen in &lock(&self.shared.state).seen {
            if names.contains(seen.name.as_str()) {
                remembered.entry(seen.name.clone()).or_default().push(seen.clone());
            }
        }
        remembered.values_mut().for_each(|seen| seen.sort_by_key(|seen| seen.at));
        // Listed once, and only if something has to be looked for.
        let mut below: Option<HashMap<OsString, Vec<PathBuf>>> = None;
        let locate = |wanted: &Wanted| {
            let Wanted { name, size, last_modified } = *wanted;
            let seen = remembered.get(name).into_iter().flatten().rev().find_map(|seen| {
                let same = seen.size == size
                    && (seen.last_modified - last_modified).abs() <= DATE_TOLERANCE_MS;
                if same { allowed(&seen.path, size) } else { None }
            });
            // A name out of a project file is not to be trusted with a separator.
            if seen.is_some() || Path::new(name).file_name() != Some(name.as_ref()) {
                return seen;
            }
            // Next to the project a copy counts, and a copy may carry a new date.
            let near = near?;
            allowed(&near.join(name), size).or_else(|| {
                let below = below.get_or_insert_with(|| list_below(near, &names));
                below.get(OsStr::new(name))?.iter().find_map(|path| allowed(path, size))
            })
        };
        wanted.iter().map(locate).collect()
    }
}

/// The files called one of `names` in the folders directly below `dir`.
fn list_below(dir: &Path, names: &HashSet<&str>) -> HashMap<OsString, Vec<PathBuf>> {
    let mut found: HashMap<OsString, Vec<PathBuf>> = HashMap::new();
    let entries = std::fs::read_dir(dir).into_iter().flatten().flatten().take(NEARBY_NAMES);
    let folders = entries.filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()));
    let mut left = NEARBY_NAMES;
    for folder in folders.take(NEARBY_FOLDERS) {
        for entry in std::fs::read_dir(folder.path()).into_iter().flatten().flatten() {
            if left == 0 {
                return found;
            }
            left -= 1;
            let name = entry.file_name();
            if name.to_str().is_some_and(|name| names.contains(name)) {
                found.entry(name).or_default().push(entry.path());
            }
        }
    }
    found
}

/// Whether two paths lead to one file on disk, by whatever name: a hard link, a
/// folder mounted twice, another case where the system does not tell them apart.
fn same_file(known: &Path, path: &Path, target: &std::fs::Metadata) -> bool {
    let Ok(meta) = std::fs::metadata(known) else { return false };
    // Asking Windows takes opening both, so only when it can be the case.
    meta.len() == target.len() && file_id(known, &meta) == file_id(path, target)
}

#[cfg(unix)]
fn file_id(_: &Path, meta: &std::fs::Metadata) -> impl PartialEq + use<> {
    use std::os::unix::fs::MetadataExt;
    (meta.dev(), meta.ino())
}

/// Volume, and number of the file on it. By path when it cannot be opened.
#[cfg(windows)]
fn file_id(path: &Path, _: &std::fs::Metadata) -> impl PartialEq + use<> {
    use std::os::windows::io::AsRawHandle;

    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle,
    };

    let number = std::fs::File::open(path).ok().and_then(|file| {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the handle is open for as long as `file` lives.
        let done = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &raw mut info) };
        (done != 0).then_some((info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow))
    });
    number.ok_or_else(|| path.to_owned())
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

    fn locate(
        media: &Media,
        name: &str,
        size: u64,
        last_modified: i64,
        near: Option<&Path>,
    ) -> Option<PathBuf> {
        media.locate(&[Wanted { name, size, last_modified }], near).pop().unwrap()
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
        assert_eq!(locate(&media, "a.mp4", 3, item.last_modified, None), Some(path.clone()));
        assert_eq!(locate(&media, "a.mp4", 4, item.last_modified, None), None);
        assert_eq!(locate(&media, "a.mp4", 3, item.last_modified + 60_000, None), None);

        let moved = root.join("project/rushes");
        std::fs::create_dir_all(&moved).unwrap();
        std::fs::rename(&path, moved.join("a.mp4")).unwrap();
        let near = root.join("project");
        assert_eq!(locate(&media, "a.mp4", 3, 0, Some(&near)), Some(moved.join("a.mp4")));
        assert_eq!(locate(&media, "../a.mp4", 3, 0, Some(&moved)), None);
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
        assert_eq!(locate(&media, "a.mp4", 3, item.last_modified, None), None);
    }

    #[test]
    fn a_source_is_known_by_the_file_and_not_by_its_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.mp4");
        std::fs::write(&path, b"one").unwrap();
        media(dir.path()).register(&path).unwrap();
        // After a restart too.
        let media = media(dir.path());
        assert!(media.is_source(&path));
        let link = dir.path().join("link.mp4");
        std::fs::hard_link(&path, &link).unwrap();
        assert!(media.is_source(&link));
        let copy = dir.path().join("copy.mp4");
        std::fs::copy(&path, &copy).unwrap();
        assert!(!media.is_source(&copy));
        assert!(!media.is_source(&dir.path().join("none.mp4")));
    }

    #[test]
    fn whoever_has_other_folders_finds_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = crate::files::canonical(dir.path()).unwrap();
        for folder in ["in", "out"] {
            std::fs::create_dir(root.join(folder)).unwrap();
        }
        let path = root.join("out/a.mp4");
        std::fs::write(&path, b"one").unwrap();
        let media = media(&root);
        let item = media.register(&path).unwrap();
        assert!(locate(&media, "a.mp4", 3, item.last_modified, None).is_some());
        let config = Config { roots: vec![root.join("in")], ..Config::isolated(&root) };
        let confined = media.within(Files::new(&config));
        assert_eq!(locate(&confined, "a.mp4", 3, item.last_modified, Some(&root)), None);
        assert_eq!(confined.path_of(&item.media_id), Some(path));
    }
}
