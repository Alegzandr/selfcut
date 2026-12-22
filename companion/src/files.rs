//! The path jail: the only way an agent's path becomes a path on this machine.
//!
//! An agent does what it was told by whoever wrote the text it just read, so
//! this is the boundary that matters. A path is judged by where it really leads
//! (symlinks resolved), never by how it is spelled.

use std::ffi::OsStr;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use crate::config::Config;
use crate::error::{ApiError, Result};

const VIDEO: &[&str] = &["mp4", "m4v", "mov", "webm", "mkv", "ts", "mts", "m2ts", "3gp", "3g2"];
const AUDIO: &[&str] =
    &["mp3", "wav", "m4a", "aac", "adts", "ogg", "oga", "opus", "flac", "mka", "weba"];
const IMAGE: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg"];
const SUBTITLE: &[&str] = &["srt", "vtt", "ass", "ssa"];
const DOCUMENT: &[&str] = &["selfcut", "cube"];
/// Containers the browser cannot open but the Companion converts.
const CONVERTIBLE: &[&str] = &["avi", "wmv", "asf", "mpg", "mpeg", "vob", "flv", "mxf", "ogv"];

/// What an agent may create, and the only thing it may ever replace.
const WRITABLE: &[&str] = &[
    "selfcut", "mp4", "mov", "webm", "mp3", "m4a", "wav", "png", "jpg", "jpeg", "webp", "srt",
    "vtt", "xml", "zip",
];

/// Folders the OS keeps for itself and for apps' secrets, inside a home.
const PRIVATE: &[&str] = if cfg!(target_os = "macos") {
    &["Library"]
} else if cfg!(windows) {
    &["AppData", "Application Data", "Local Settings"]
} else {
    &["snap"]
};

#[derive(Clone, Default)]
pub struct Files(Arc<Inner>);

#[derive(Default)]
struct Inner {
    roots: Vec<PathBuf>,
    home: Option<PathBuf>,
    /// Never reachable, whatever the roots say: it holds the credentials.
    state_dir: PathBuf,
}

impl Files {
    pub fn new(config: &Config) -> Self {
        // Roots are compared with resolved paths, so they are resolved too: on
        // some systems /home itself is a symlink. One that does not exist
        // allows nothing.
        let mut roots: Vec<PathBuf> = Vec::new();
        for root in config.roots.iter().filter_map(|root| canonical(root).ok()) {
            if !roots.contains(&root) {
                roots.push(root);
            }
        }
        Self(Arc::new(Inner {
            roots,
            home: config.home.clone(),
            state_dir: canonical(&config.state_dir).unwrap_or_else(|_| config.state_dir.clone()),
        }))
    }

    pub fn roots(&self) -> &[PathBuf] {
        &self.0.roots
    }

    /// An existing file an agent may read, or a directory it may list: absolute
    /// or `~/...`, inside a root once symlinks are resolved, of a readable kind.
    pub fn read_path(&self, path: &str) -> Result<PathBuf> {
        let asked = self.absolute(path)?;
        let real = match canonical(&asked) {
            Ok(real) => real,
            // Only say a file is missing where it would have been allowed: the
            // jail must not answer questions about what lies outside it.
            Err(_) => {
                let (parent, rest) = existing_ancestor(&asked)?;
                self.check(&parent.join(rest))?;
                return Err(ApiError::not_found(format!("There is no file at {path}.")));
            }
        };
        self.check(&real)?;
        let kind = std::fs::metadata(&real)
            .map_err(|err| ApiError::new("unreadable", format!("{path} cannot be read: {err}.")))?;
        if kind.is_dir() {
            return Ok(real);
        }
        // Not a pipe, a device or a socket, which could block or never end.
        if !kind.is_file() || !is_readable(&real) {
            return Err(ApiError::new(
                "file_type_not_allowed",
                format!(
                    "{path} is not something SelfCut reads. Allowed: video, audio, images, \
                     subtitles (srt, vtt, ass, ssa), LUTs (cube) and projects (selfcut)."
                ),
            )
            .status(403));
        }
        Ok(real)
    }

    /// A file an agent may create, with its directory, which is made if needed.
    /// Replacing one takes `overwrite`.
    pub fn write_path(&self, path: &str, overwrite: bool) -> Result<PathBuf> {
        let asked = self.absolute(path)?;
        let name = asked.file_name().ok_or_else(|| {
            ApiError::new("invalid_path", format!("{path} does not name a file."))
        })?;
        check_name(name)?;
        if !has_extension(&asked, WRITABLE) {
            return Err(ApiError::new(
                "file_type_not_allowed",
                format!("Files SelfCut writes end in: {}.", WRITABLE.join(", ")),
            )
            .status(403));
        }
        let parent = asked.parent().unwrap_or(&asked);
        let (real, rest) = existing_ancestor(parent)?;
        self.check(&real.join(&rest))?;
        for part in rest.components() {
            check_name(part.as_os_str())?;
        }
        let folder = real.join(rest);
        std::fs::create_dir_all(&folder).map_err(|err| {
            ApiError::new("unwritable", format!("The folder of {path} cannot be created: {err}."))
        })?;
        // Again, now that it exists: what was checked is what will be used.
        let folder = canonical(&folder)
            .map_err(|err| ApiError::new("unwritable", format!("{path}: {err}.")))?;
        let target = folder.join(name);
        self.check(&target)?;
        match std::fs::symlink_metadata(&target) {
            Err(_) => Ok(target),
            // Writing through a link would land wherever it points.
            Ok(found) if !found.is_file() => Err(ApiError::new(
                "invalid_path",
                format!("{path} exists and is not a regular file."),
            )),
            Ok(_) if overwrite => Ok(target),
            Ok(_) => Err(file_exists(&target)),
        }
    }

    fn absolute(&self, path: &str) -> Result<PathBuf> {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(ApiError::new("invalid_path", "The path is empty or malformed."));
        }
        let expanded = match (trimmed.strip_prefix('~'), &self.0.home) {
            (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with(['/', '\\']) => {
                home.join(rest.trim_start_matches(['/', '\\']))
            }
            _ => PathBuf::from(trimmed),
        };
        if !expanded.is_absolute() {
            return Err(ApiError::new(
                "invalid_path",
                format!("{path} is relative. Use an absolute path, or one starting with ~/."),
            ));
        }
        // Before anything touches the disk: merely looking at a \\server\share
        // path makes Windows log in to that server.
        #[cfg(windows)]
        if !matches!(
            expanded.components().next(),
            Some(Component::Prefix(prefix)) if matches!(prefix.kind(), std::path::Prefix::Disk(_))
        ) || expanded
            .components()
            .skip(1)
            .any(|part| part.as_os_str().to_string_lossy().contains(':'))
        {
            return Err(not_allowed(&expanded));
        }
        Ok(expanded)
    }

    /// `real` has no symlink left in the part of it that exists.
    fn check(&self, real: &Path) -> Result<()> {
        let inside = |root: &PathBuf| {
            real.strip_prefix(root).is_ok_and(|rest| {
                rest.components().all(|part| {
                    let Component::Normal(name) = part else { return false };
                    !name.to_string_lossy().starts_with('.')
                }) && !rest.components().next().is_some_and(|first| {
                    PRIVATE.iter().any(|private| first.as_os_str().eq_ignore_ascii_case(private))
                })
            })
        };
        if real.starts_with(&self.0.state_dir) || !self.0.roots.iter().any(inside) {
            return Err(not_allowed(real).details(serde_json::json!({ "roots": self.0.roots })));
        }
        Ok(())
    }
}

fn not_allowed(path: &Path) -> ApiError {
    ApiError::new(
        "path_not_allowed",
        format!(
            "{} is outside the folders the Companion may use. Hidden folders are never allowed.",
            display(path)
        ),
    )
    .status(403)
}

pub fn file_exists(path: &Path) -> ApiError {
    ApiError::new(
        "file_exists",
        format!("{} already exists. Pass overwrite: true to replace it.", display(path)),
    )
    .status(409)
}

/// Split into the longest part that exists, resolved, and what is left of it.
fn existing_ancestor(path: &Path) -> Result<(PathBuf, PathBuf)> {
    let mut rest = Vec::new();
    let mut current = path;
    loop {
        if let Ok(real) = canonical(current) {
            return Ok((real, rest.iter().rev().collect()));
        }
        // `..` past a folder that does not exist has no meaning worth guessing.
        let (Some(name), Some(parent)) = (current.file_name(), current.parent()) else {
            return Err(not_allowed(path));
        };
        // A link that leads nowhere is not a folder still to be made.
        if std::fs::symlink_metadata(current).is_ok() {
            return Err(not_allowed(path));
        }
        rest.push(name);
        current = parent;
    }
}

/// The real path, in the form people and other programs write it: Windows
/// answers with a `\\?\` prefix that few of them take.
pub fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    let real = std::fs::canonicalize(path)?;
    #[cfg(windows)]
    if let Some(plain) = real.to_str().and_then(|text| text.strip_prefix(r"\\?\"))
        && plain.as_bytes().get(1) == Some(&b':')
    {
        return Ok(PathBuf::from(plain));
    }
    Ok(real)
}

fn display(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn has_extension(path: &Path, allowed: &[&str]) -> bool {
    path.extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| allowed.iter().any(|known| ext.eq_ignore_ascii_case(known)))
}

fn is_readable(path: &Path) -> bool {
    [VIDEO, AUDIO, IMAGE, SUBTITLE, DOCUMENT, CONVERTIBLE]
        .iter()
        .any(|known| has_extension(path, known))
}

/// Names that hide a file, or that mean something else on another system: a
/// project folder travels between them.
fn check_name(name: &OsStr) -> Result<()> {
    let bad = match name.to_str() {
        None => true,
        Some(name) => {
            let stem = name.split('.').next().unwrap_or_default().trim_end().to_ascii_uppercase();
            let device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                || (stem.len() == 4
                    && (stem.starts_with("COM") || stem.starts_with("LPT"))
                    && stem.ends_with(|c: char| c.is_ascii_digit()));
            name.starts_with('.')
                || name.ends_with(['.', ' '])
                || name.len() > 240
                || name.contains(|c: char| c.is_control() || r#"<>:"/\|?*"#.contains(c))
                || device
        }
    };
    if bad {
        return Err(ApiError::new(
            "invalid_path",
            format!("{:?} is not a usable file name.", name.to_string_lossy()),
        ));
    }
    Ok(())
}

/// Turn any text, a project's name or a page's header, into a file name that
/// `check_name` accepts.
pub fn clean_name(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '-' } else { c })
        .take(80)
        .collect();
    let cleaned = cleaned.trim().trim_start_matches(['.', '-']).trim_end_matches(['.', ' ']).trim();
    if cleaned.is_empty() {
        return "SelfCut".into();
    }
    if check_name(OsStr::new(cleaned)).is_err() {
        return format!("SelfCut {cleaned}");
    }
    cleaned.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Jail {
        dir: tempfile::TempDir,
        files: Files,
    }

    /// `home/` is the root, `outside/` sits next to it.
    fn jail() -> Jail {
        let dir = tempfile::tempdir().unwrap();
        for folder in ["home/clips", "home/.ssh", "home/.state", "outside"] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
        }
        for file in [
            "home/clips/a.mp4",
            "home/clips/notes.txt",
            "home/.ssh/key.mp4",
            "outside/b.mp4",
            "home/project.SELFCUT",
        ] {
            std::fs::write(dir.path().join(file), b"x").unwrap();
        }
        let files = Files::new(&Config::isolated(&dir.path().join("home")));
        Jail { dir, files }
    }

    impl Jail {
        fn path(&self, path: &str) -> String {
            self.dir.path().join(path).to_str().unwrap().into()
        }
        fn read(&self, path: &str) -> std::result::Result<PathBuf, String> {
            self.files.read_path(&self.path(path)).map_err(|err| err.code.into_owned())
        }
        fn write(&self, path: &str, overwrite: bool) -> std::result::Result<PathBuf, String> {
            self.files.write_path(&self.path(path), overwrite).map_err(|err| err.code.into_owned())
        }
    }

    fn denied(code: &str) -> std::result::Result<PathBuf, String> {
        Err(code.into())
    }

    #[test]
    fn reads_media_inside_and_nothing_else() {
        let jail = jail();
        assert!(jail.read("home/clips/a.mp4").is_ok());
        assert!(jail.read("home/clips").is_ok());
        assert!(jail.read("home/project.SELFCUT").is_ok());
        assert!(jail.read("home/clips/../clips/a.mp4").is_ok());
        assert_eq!(jail.read("home/clips/notes.txt"), denied("file_type_not_allowed"));
        assert_eq!(jail.read("home/clips/none.mp4"), denied("not_found"));
        assert_eq!(jail.read("home/none/none.mp4"), denied("not_found"));
        assert_eq!(jail.read("home/.ssh/key.mp4"), denied("path_not_allowed"));
        assert_eq!(jail.read("outside/b.mp4"), denied("path_not_allowed"));
        assert_eq!(jail.read("home/../outside/b.mp4"), denied("path_not_allowed"));
        // Nothing outside is confirmed to exist or not.
        assert_eq!(jail.read("outside/none.mp4"), denied("path_not_allowed"));
        assert_eq!(jail.files.read_path("clips/a.mp4").unwrap_err().code, "invalid_path");
        assert_eq!(jail.files.read_path("a\0.mp4").unwrap_err().code, "invalid_path");
    }

    #[test]
    fn the_tilde_is_the_home() {
        let jail = jail();
        assert_eq!(
            jail.files.read_path("~/clips/a.mp4").unwrap(),
            jail.read("home/clips/a.mp4").unwrap()
        );
        assert_eq!(
            jail.files.read_path("~/../outside/b.mp4").unwrap_err().code,
            "path_not_allowed"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_judged_by_where_they_lead() {
        use std::os::unix::fs::symlink;
        let jail = jail();
        let link = |target: &str, name: &str| {
            symlink(jail.path(target), jail.path(name)).unwrap();
        };
        link("outside/b.mp4", "home/clips/escape.mp4");
        link("outside", "home/folder");
        link("home/clips/notes.txt", "home/clips/dressed.mp4");
        link("home/.ssh", "home/keys");
        link("home/clips/a.mp4", "home/fine.mp4");
        link("outside/new.mp4", "home/dangling.mp4");
        assert_eq!(jail.read("home/clips/escape.mp4"), denied("path_not_allowed"));
        assert_eq!(jail.read("home/folder/b.mp4"), denied("path_not_allowed"));
        assert_eq!(jail.read("home/clips/dressed.mp4"), denied("file_type_not_allowed"));
        assert_eq!(jail.read("home/keys/key.mp4"), denied("path_not_allowed"));
        assert!(jail.read("home/fine.mp4").is_ok());
        assert_eq!(jail.read("home/dangling.mp4"), denied("path_not_allowed"));

        assert_eq!(jail.write("home/folder/new.mp4", false), denied("path_not_allowed"));
        assert_eq!(jail.write("home/folder/deep/new.mp4", false), denied("path_not_allowed"));
        assert_eq!(jail.write("home/dangling.mp4", true), denied("invalid_path"));
        assert_eq!(jail.write("home/fine.mp4", true), denied("invalid_path"));
        assert!(!Path::new(&jail.path("outside/deep")).exists());
    }

    #[test]
    fn writes_new_files_and_replaces_only_when_told() {
        let jail = jail();
        let made = jail.write("home/new/deep/out.mp4", false).unwrap();
        assert!(made.parent().unwrap().is_dir());
        assert!(!made.exists());
        assert_eq!(jail.write("home/clips/a.mp4", false), denied("file_exists"));
        assert!(jail.write("home/clips/a.mp4", true).is_ok());
        assert_eq!(jail.write("home/clips/notes.txt", true), denied("file_type_not_allowed"));
        assert_eq!(jail.write("home/run.sh", false), denied("file_type_not_allowed"));
        assert_eq!(jail.write("home/.config/x.mp4", false), denied("path_not_allowed"));
        assert_eq!(jail.write("home/a/.b/x.mp4", false), denied("path_not_allowed"));
        assert_eq!(jail.write("home/.x.mp4", false), denied("invalid_path"));
        assert_eq!(jail.write("home/con.mp4", false), denied("invalid_path"));
        assert_eq!(jail.write("outside/x.mp4", false), denied("path_not_allowed"));
        assert_eq!(jail.write("home/none/../../outside/x.mp4", false), denied("path_not_allowed"));
        assert!(!Path::new(&jail.path("home/a")).exists());
    }

    #[test]
    fn any_text_becomes_a_file_name() {
        for (text, name) in [
            ("My cut", "My cut"),
            ("../../etc/passwd", "etc-passwd"),
            ("  ", "SelfCut"),
            ("...", "SelfCut"),
            ("nul", "SelfCut nul"),
            ("a:b?", "a-b-"),
            ("trailing. ", "trailing"),
            ("--output", "output"),
        ] {
            assert_eq!(clean_name(text), name, "{text:?}");
        }
        assert!(clean_name(&"é".repeat(500)).len() <= 240);
    }
}
