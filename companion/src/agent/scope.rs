//! What one agent may reach: the folders of the Companion, or its own when it
//! was started with `mcp --root`. Made anew for each call, and the only jail the
//! tools go through.

use std::path::{Path, PathBuf};

use crate::app::App;
use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::files::Files;
use crate::media::Media;

#[derive(Clone)]
pub struct Scope {
    pub files: Files,
    pub media: Media,
    /// Where files go when the agent names no place.
    pub projects_dir: PathBuf,
    pub renders_dir: PathBuf,
}

impl Scope {
    /// `roots` replace the folders of the Companion, wider or narrower.
    pub fn new(app: &App, roots: Option<Vec<PathBuf>>) -> Result<Self> {
        let config = &app.config;
        let mut scope = Self {
            files: app.files.clone(),
            media: app.media.clone(),
            projects_dir: config.projects_dir.clone(),
            renders_dir: config.renders_dir.clone(),
        };
        let Some(roots) = roots else { return Ok(scope) };
        scope.files = Files::new(&Config { roots, ..Config::clone(config) });
        scope.media = app.media.within(scope.files.clone());
        let Some(first) = scope.files.roots().first() else {
            return Err(ApiError::new(
                "path_not_allowed",
                "None of the folders this agent was given with --root exists, so it can use none.",
            )
            .status(403));
        };
        // The usual folders, unless they are out of its reach.
        let home = first.join("SelfCut");
        for (dir, name) in
            [(&mut scope.projects_dir, "Projects"), (&mut scope.renders_dir, "Renders")]
        {
            if !covers(&scope.files, dir) {
                *dir = home.join(name);
            }
        }
        Ok(scope)
    }

    /// Whether a path is inside these folders, there or not.
    pub fn covers(&self, path: &Path) -> bool {
        covers(&self.files, path)
    }
}

fn covers(files: &Files, path: &Path) -> bool {
    match files.read_path(&path.to_string_lossy()) {
        Ok(_) => true,
        // Only said of a path that would have been allowed.
        Err(error) => error.code == "not_found",
    }
}
