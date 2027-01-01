//! Destinations of files the Companion writes. A page fills them by id and
//! never sees a path it chose; nothing shows up under the final name before it
//! is complete.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::error::{ApiError, Result};
use crate::files::{clean_name, file_exists};
use crate::log;
use crate::util::{base_name, lock, private_dir, random_id, sibling, write_private};

#[derive(Debug, Clone, Serialize)]
pub struct OutputFile {
    pub path: PathBuf,
    pub size: u64,
}

#[derive(Clone)]
pub struct Outputs(Arc<Mutex<State>>);

struct State {
    /// One small file per draft, naming it: what a killed Companion leaves in
    /// the user's folders is found and removed at the next start.
    records: PathBuf,
    entries: HashMap<String, Entry>,
    /// Every file delivered since the start: what `/v1/reveal` may show.
    delivered: HashSet<PathBuf>,
}

struct Entry {
    path: PathBuf,
    overwrite: bool,
    file: Option<OutputFile>,
}

/// What to do when the destination already exists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Taken {
    Replace,
    Refuse,
    /// "name (2).mov", like a browser's downloads.
    Rename,
}

/// A file being written next to its destination. Dropped uncommitted, it leaves
/// nothing behind.
pub struct Draft {
    outputs: Outputs,
    id: Option<String>,
    path: PathBuf,
    temp: PathBuf,
    taken: Taken,
    done: bool,
    /// Goes last, after the file it names.
    _record: Option<Record>,
}

/// The suffix of a file that is still being written.
const PART: &str = "part";

pub struct Record(PathBuf);

impl Record {
    /// `None` when it cannot be kept, which is no reason not to render.
    fn new(folder: &Path, temp: &Path) -> Option<Self> {
        let record = folder.join(random_id());
        let written = std::path::absolute(temp)
            .and_then(|temp| Ok(serde_json::to_vec(&temp)?))
            .and_then(|bytes| private_dir(folder).and_then(|()| write_private(&record, &bytes)));
        match written {
            Ok(()) => Some(Self(record)),
            Err(err) => {
                log!("draft not recorded: {err}");
                None
            }
        }
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Remove what a Companion that was killed was in the middle of writing. Only
/// for the process holding the instance lock, before it writes anything.
pub fn purge(state_dir: &Path) -> Leftovers {
    let folder = state_dir.join("drafts");
    let mut found = Vec::new();
    for record in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let record = Record(record.path());
        let temp: Option<PathBuf> =
            std::fs::read(&record.0).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
        let Some(temp) = temp.filter(|temp| is_draft(temp)) else { continue };
        let removed = std::fs::remove_file(&temp);
        // On a drive that is not there today, perhaps. Kept for another day.
        if removed.is_err() && !temp.parent().is_some_and(Path::is_dir) {
            std::mem::forget(record);
        } else {
            found.push((temp, record));
        }
    }
    Leftovers(found)
}

/// The ffmpeg of a killed Companion ends a moment after it. Until then it may
/// hold its file, or only be about to create it.
pub struct Leftovers(Vec<(PathBuf, Record)>);

impl Leftovers {
    pub async fn purge_again(self) {
        if self.0.is_empty() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        for (temp, _record) in self.0 {
            let _ = std::fs::remove_file(temp);
        }
    }
}

/// Made by `sibling`, and nothing a record could be made to point at instead.
fn is_draft(path: &Path) -> bool {
    let name = base_name(path);
    path.is_absolute() && name.starts_with('.') && name.ends_with(&format!(".{PART}"))
}

impl Outputs {
    pub fn new(state_dir: &Path) -> Self {
        let records = state_dir.join("drafts");
        let (entries, delivered) = Default::default();
        Self(Arc::new(Mutex::new(State { records, entries, delivered })))
    }

    /// Returns the output id to put in `RenderParams`. Nothing is written until
    /// the page delivers, and then atomically. The caller has put `path`
    /// through the jail.
    pub fn create(&self, path: PathBuf, overwrite: bool) -> String {
        let id = random_id();
        lock(&self.0).entries.insert(id.clone(), Entry { path, overwrite, file: None });
        id
    }

    pub fn finished(&self, id: &str) -> Option<OutputFile> {
        lock(&self.0).entries.get(id).and_then(|entry| entry.file.clone())
    }

    /// Forget an output, dropping what was half written. A finished file stays.
    pub fn discard(&self, id: &str) {
        lock(&self.0).entries.remove(id);
    }

    /// Start writing an output an agent asked for.
    pub fn draft(&self, id: &str) -> Result<Draft> {
        let state = lock(&self.0);
        let entry = state.entries.get(id).ok_or_else(|| {
            ApiError::not_found("This render was canceled, or is not one the Companion asked for.")
        })?;
        if entry.file.is_some() {
            return Err(
                ApiError::new("already_finished", "This output is already written.").status(409)
            );
        }
        let taken = if entry.overwrite { Taken::Replace } else { Taken::Refuse };
        let (id, path) = (Some(id.to_owned()), entry.path.clone());
        drop(state);
        self.open(id, path, taken)
    }

    /// Start writing a file the user exported themselves, under `folder`.
    pub fn draft_in(&self, folder: &Path, name: &str, ext: &str) -> Result<Draft> {
        self.open(None, folder.join(format!("{}.{ext}", clean_name(name))), Taken::Rename)
    }

    fn open(&self, id: Option<String>, path: PathBuf, taken: Taken) -> Result<Draft> {
        let folder = path.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(folder).map_err(|err| cannot_write(folder, &err))?;
        let temp = sibling(&path, PART);
        // Before the file it is about, so that there is never one without.
        let record = Record::new(&lock(&self.0).records, &temp);
        // Now rather than after a long render: a folder that cannot be written
        // to is better discovered before the work than after.
        std::fs::File::create_new(&temp).map_err(|err| cannot_write(folder, &err))?;
        Ok(Draft { outputs: self.clone(), id, path, temp, taken, done: false, _record: record })
    }

    /// Whether this file was written by this run of the Companion.
    pub fn is_ours(&self, path: &Path) -> bool {
        lock(&self.0).delivered.contains(path)
    }
}

impl Draft {
    /// The intended destination. A name already taken may end up numbered.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Where to write until `commit`.
    pub fn temp(&self) -> &Path {
        &self.temp
    }

    /// Give the file its name, in one step. Blocking: it flushes to disk first.
    pub fn commit(mut self) -> Result<OutputFile> {
        let fail = |err: io::Error| cannot_write(&self.path, &err);
        let size = std::fs::File::options()
            .write(true)
            .open(&self.temp)
            .and_then(|file| file.sync_all().and_then(|()| file.metadata()))
            .map_err(fail)?
            .len();
        // An agent that gave up on a render does not want its file.
        if let Some(id) = &self.id
            && !lock(&self.outputs.0).entries.contains_key(id)
        {
            return Err(ApiError::new("canceled", "This render was canceled.").status(409));
        }
        let path = self.place()?;
        self.done = true;
        let file = OutputFile { path, size };
        let mut state = lock(&self.outputs.0);
        state.delivered.insert(file.path.clone());
        if let Some(entry) = self.id.as_ref().and_then(|id| state.entries.get_mut(id)) {
            entry.file = Some(file.clone());
        }
        Ok(file)
    }

    fn place(&self) -> Result<PathBuf> {
        if self.taken == Taken::Replace {
            std::fs::rename(&self.temp, &self.path).map_err(|e| cannot_write(&self.path, &e))?;
            return Ok(self.path.clone());
        }
        let stem = self.path.file_stem().unwrap_or_default().to_string_lossy();
        let ext = self.path.extension().unwrap_or_default().to_string_lossy();
        for n in 1..10_000 {
            let path = match n {
                1 => self.path.clone(),
                _ => self.path.with_file_name(format!("{stem} ({n}).{ext}")),
            };
            match rename_new(&self.temp, &path) {
                Ok(()) => return Ok(path),
                Err(err) if err.kind() != io::ErrorKind::AlreadyExists => {
                    return Err(cannot_write(&path, &err));
                }
                Err(_) if self.taken == Taken::Refuse => return Err(file_exists(&path)),
                Err(_) => {}
            }
        }
        Err(file_exists(&self.path))
    }
}

impl Drop for Draft {
    fn drop(&mut self) {
        if !self.done {
            let _ = std::fs::remove_file(&self.temp);
        }
    }
}

/// Rename, failing if the target exists. A hard link does both in one step;
/// where the file system has none (exFAT, some network shares) a check just
/// before the rename is the best there is.
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    match std::fs::hard_link(from, to) {
        Ok(()) => {
            let _ = std::fs::remove_file(from);
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Err(err),
        Err(_) if std::fs::symlink_metadata(to).is_ok() => Err(io::ErrorKind::AlreadyExists.into()),
        Err(_) => std::fs::rename(from, to),
    }
}

fn cannot_write(path: &Path, err: &io::Error) -> ApiError {
    let code = match err.kind() {
        io::ErrorKind::StorageFull => "disk_full",
        _ => "unwritable",
    };
    ApiError::new(code, format!("{} cannot be written: {err}.", path.display())).status(500)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_draft_only_shows_up_complete() {
        let (dir, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let outputs = Outputs::new(state.path());
        let path = dir.path().join("out.mp4");
        let id = outputs.create(path.clone(), false);
        assert!(names(dir.path()).is_empty());
        let draft = outputs.draft(&id).unwrap();
        std::fs::write(draft.temp(), b"half").unwrap();
        assert!(!path.exists());
        drop(draft);
        assert!(names(dir.path()).is_empty());

        let draft = outputs.draft(&id).unwrap();
        std::fs::write(draft.temp(), b"whole").unwrap();
        assert!(outputs.finished(&id).is_none());
        assert_eq!(draft.commit().unwrap().size, 5);
        assert_eq!(names(dir.path()), ["out.mp4"]);
        assert_eq!(outputs.finished(&id).unwrap().path, path);
        assert!(outputs.is_ours(&path));
        assert_eq!(outputs.draft(&id).err().unwrap().code, "already_finished");
        outputs.discard(&id);
        assert!(path.exists());
    }

    #[test]
    fn a_file_that_appeared_meanwhile_is_not_replaced() {
        let (dir, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let outputs = Outputs::new(state.path());
        let path = dir.path().join("out.mp4");
        let refuse = outputs.draft(&outputs.create(path.clone(), false)).unwrap();
        let replace = outputs.draft(&outputs.create(path.clone(), true)).unwrap();
        std::fs::write(&path, b"precious").unwrap();
        assert_eq!(refuse.commit().unwrap_err().code, "file_exists");
        assert_eq!(std::fs::read(&path).unwrap(), b"precious");
        replace.commit().unwrap();
        assert_eq!(names(dir.path()), ["out.mp4"]);
        assert_eq!(std::fs::read(&path).unwrap(), b"");
    }

    #[test]
    fn a_canceled_output_is_not_delivered() {
        let (dir, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let outputs = Outputs::new(state.path());
        let id = outputs.create(dir.path().join("out.mp4"), false);
        let draft = outputs.draft(&id).unwrap();
        outputs.discard(&id);
        assert_eq!(draft.commit().unwrap_err().code, "canceled");
        assert!(names(dir.path()).is_empty());
        assert_eq!(outputs.draft(&id).err().unwrap().code, "not_found");
    }

    #[test]
    fn exports_of_the_same_name_line_up() {
        let (dir, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let folder = dir.path().join("Renders");
        let outputs = Outputs::new(state.path());
        for _ in 0..3 {
            outputs.draft_in(&folder, "My/cut", "mov").unwrap().commit().unwrap();
        }
        assert_eq!(names(&folder), ["My-cut (2).mov", "My-cut (3).mov", "My-cut.mov"]);
    }

    #[test]
    fn what_a_kill_leaves_behind_goes_at_the_next_start() {
        let (dir, state) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let folder = dir.path().join("Renders");
        let outputs = Outputs::new(state.path());
        let killed = outputs.draft_in(&folder, "Film", "mov").unwrap();
        outputs.draft_in(&folder, "Whole", "mov").unwrap().commit().unwrap();
        std::mem::forget(killed);
        // Neither someone else's file, nor one a record was made to name.
        std::fs::write(folder.join(".theirs.part"), b"x").unwrap();
        let lie = serde_json::to_vec(&folder.join("Whole.mov")).unwrap();
        std::fs::write(state.path().join("drafts/lie"), lie).unwrap();
        // A drive that is not there today keeps its record.
        let away = dir.path().join("away/.Film.mov.0.part");
        let away = serde_json::to_vec(&away).unwrap();
        std::fs::write(state.path().join("drafts/away"), away).unwrap();
        assert_eq!(names(&folder).len(), 3);

        purge(state.path());
        assert_eq!(names(&folder), [".theirs.part", "Whole.mov"]);
        assert_eq!(names(&state.path().join("drafts")), ["away"]);
    }
}
