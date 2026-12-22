//! What the Companion needs to know of a `.selfcut` document, which is little:
//! whose sources it names, and whether two of them hold the same edit. Reading
//! and writing the format itself is the engine's job.

use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::error::{ApiError, Result};
use crate::util::{Hash, hex, now_ms, private_dir, sha256, sibling};

pub const EXTENSION: &str = "selfcut";
const FORMAT: &str = "selfcut-project";

#[derive(Deserialize)]
struct Document {
    format: String,
    project: Project,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Project {
    id: String,
    #[serde(default)]
    aspect_ratio: String,
}

#[derive(Deserialize)]
struct Asset {
    id: String,
    source: Source,
}

/// A source file as the project remembers it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub name: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub last_modified: f64,
}

#[derive(Debug, Clone)]
pub struct Outline {
    pub id: String,
    pub aspect_ratio: String,
    /// Asset id, and the file it was imported from.
    pub sources: Vec<(String, Source)>,
}

pub fn outline(text: &str) -> Result<Outline> {
    let invalid = || ApiError::new("invalid_project", "This is not a SelfCut project file.");
    let document: Document = serde_json::from_str(text).map_err(|_| invalid())?;
    if document.format != FORMAT {
        return Err(invalid());
    }
    Ok(Outline {
        id: document.project.id,
        aspect_ratio: document.project.aspect_ratio,
        sources: document.assets.into_iter().map(|asset| (asset.id, asset.source)).collect(),
    })
}

/// Identity of the edit a document holds. Every serialization stamps `savedAt`
/// with the clock, so that one field is left out: saving twice without a change
/// in between must read as no change.
pub fn fingerprint(text: &str) -> Hash {
    const KEY: &str = r#""savedAt":""#;
    let mut hash = Sha256::new();
    // The header comes before anything a user typed, so the first hit is the field.
    let stamp = text.find(KEY).and_then(|at| {
        let start = at + KEY.len();
        text[start..].find('"').map(|length| (start, start + length))
    });
    match stamp {
        Some((start, end)) => {
            hash.update(&text[..start]);
            hash.update(&text[end..]);
        }
        None => hash.update(text),
    }
    hash.finalize().into()
}

/// Replace `path` in one step: a reader sees the old file or the new one, and a
/// crash leaves one of the two.
pub fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    let draft = sibling(path, "tmp");
    let written = (|| {
        let mut file = std::fs::File::create_new(&draft)?;
        if let Ok(old) = std::fs::metadata(path) {
            file.set_permissions(old.permissions())?;
        }
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&draft, path)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&draft);
    }
    written
}

/// Write a file that must not exist yet.
pub fn create(path: &Path, text: &str) -> std::io::Result<()> {
    let mut file = std::fs::File::create_new(path)?;
    let written = file.write_all(text.as_bytes()).and_then(|()| file.sync_all());
    if written.is_err() {
        let _ = std::fs::remove_file(path);
    }
    written
}

/// First of `stem.ext`, `stem 2.ext`, `stem 3.ext`... in `dir` that is free.
pub fn free_name(dir: &Path, stem: &str, extension: &str) -> PathBuf {
    free_name_unless(dir, stem, extension, |_| false)
}

/// Same, leaving out the names something still running is going to use.
pub fn free_name_unless(
    dir: &Path,
    stem: &str,
    extension: &str,
    promised: impl Fn(&Path) -> bool,
) -> PathBuf {
    (1u32..)
        .map(|n| match n {
            1 => dir.join(format!("{stem}.{extension}")),
            _ => dir.join(format!("{stem} {n}.{extension}")),
        })
        .find(|path| !path.exists() && !promised(path))
        .expect("a directory does not hold 4 billion files")
}

const KEPT_PER_PROJECT: usize = 10;
const KEPT_IN_ALL: usize = 200;

/// Copy a project file away before an agent's first rewrite of it.
pub fn back_up(dir: &Path, path: &Path) -> std::io::Result<PathBuf> {
    private_dir(dir)?;
    // The same name in two folders is two projects.
    let origin = hex(&sha256(path.as_os_str().as_encoded_bytes())[..4]);
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    // Milliseconds, the same width for the next two centuries: names sort by age.
    let when = now_ms();
    let backup = free_name(dir, &format!("{stem}.{origin}.{when}"), EXTENSION);
    std::fs::copy(path, &backup)?;
    prune(dir, &format!(".{origin}."), KEPT_PER_PROJECT);
    prune(dir, "", KEPT_IN_ALL);
    Ok(backup)
}

fn prune(dir: &Path, marker: &str, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let mut files: Vec<_> = entries
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().contains(marker))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    files.sort();
    let excess = files.len().saturating_sub(keep);
    for (_, path) in &files[..excess] {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saving_again_without_a_change_is_the_same_edit() {
        let doc = |at: &str, name: &str| {
            format!(
                r#"{{"format":"selfcut-project","savedAt":"{at}","project":{{"id":"{name}"}}}}"#
            )
        };
        assert_eq!(fingerprint(&doc("1", "a")), fingerprint(&doc("22", "a")));
        assert_ne!(fingerprint(&doc("1", "a")), fingerprint(&doc("1", "b")));
        assert_ne!(fingerprint("x"), fingerprint("y"));
    }

    #[test]
    fn backups_are_pruned_per_project() {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("a.selfcut");
        let other = dir.path().join("other.selfcut");
        std::fs::write(&project, "x").unwrap();
        std::fs::write(&other, "x").unwrap();
        let backups = dir.path().join("backups");
        back_up(&backups, &other).unwrap();
        for _ in 0..KEPT_PER_PROJECT + 3 {
            back_up(&backups, &project).unwrap();
        }
        assert_eq!(std::fs::read_dir(&backups).unwrap().count(), KEPT_PER_PROJECT + 1);
    }

    #[test]
    fn replacing_leaves_no_draft_behind_and_creating_never_replaces() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.selfcut");
        create(&path, "one").unwrap();
        assert!(create(&path, "two").is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "one");
        replace(&path, "three").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "three");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(replace(&dir.path().join("no/such/dir.selfcut"), "x").is_err());
    }

    #[test]
    fn only_a_selfcut_document_is_one() {
        assert_eq!(outline("{}").unwrap_err().code, "invalid_project");
        assert_eq!(outline("not json").unwrap_err().code, "invalid_project");
        let text = r#"{"format":"selfcut-project","version":1,"project":{"id":"p","aspectRatio":"9:16"},
            "assets":[{"id":"a","source":{"name":"clip.mp4","size":3,"lastModified":1.5}}]}"#;
        let outline = outline(text).unwrap();
        assert_eq!((outline.id.as_str(), outline.aspect_ratio.as_str()), ("p", "9:16"));
        assert_eq!(outline.sources[0].1.name, "clip.mp4");
    }
}
