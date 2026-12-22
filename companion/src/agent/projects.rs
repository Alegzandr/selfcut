//! Projects on disk, edited through the one engine page.
//!
//! The file is the truth. The engine holds one project at a time and may vanish
//! at any moment, so every change is written back before the agent hears of it,
//! and whatever the engine lost is loaded again from the file.
//!
//! One lock, `Slot`, stands for the engine page: whoever holds it decides what
//! is loaded. It is held for one command and the save that follows. A render is
//! long and only needs its project to stay loaded, so it leaves a mark in
//! `rendering` instead, which forbids a switch and nothing else.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};

use super::document::{self, Outline};
use super::scope::Scope;
use crate::app::App;
use crate::error::{ApiError, Result};
use crate::files::Files;
use crate::hub::{CommandResult, PageId, Progress};
use crate::media::Wanted;
use crate::util::{Hash, lock, private_dir, write_private};

/// Serializing is instant. A page that takes this long is hung, and holding on
/// to it would block every project.
const SAVE_TIMEOUT: Duration = Duration::from_secs(60);

/// Projects whose id still works after they were closed, or after a Companion
/// that restarted under an agent.
const REMEMBERED: usize = 50;

#[derive(Clone, Default)]
pub struct Projects(Arc<Inner>);

#[derive(Default)]
struct Inner {
    registry: Mutex<Registry>,
    slot: Arc<tokio::sync::Mutex<Slot>>,
    rendering: Mutex<HashMap<PageId, String>>,
}

#[derive(Default)]
struct Registry {
    open: Vec<Open>,
    /// Read from disk on first use.
    remembered: Option<Remembered>,
}

/// What survives the Companion, oldest first.
#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
struct Remembered {
    projects: Vec<Known>,
    /// Agent id, and the project it used last. Without it an agent that relies
    /// on its current project would silently move to the user's tab.
    current: Vec<(String, String)>,
}

#[derive(Serialize, Deserialize)]
struct Known {
    id: String,
    path: PathBuf,
}

#[derive(Clone)]
struct Open {
    id: String,
    path: PathBuf,
    /// Id inside the document. An agent reads it in the engine's answers and may
    /// well use it, so it resolves too.
    document_id: String,
    /// The edit this side last read from or wrote to the file.
    known: Option<Hash>,
    /// Changed by an agent since it was loaded: the engine then holds work that
    /// exists nowhere else if someone overwrites the file.
    edited: bool,
    backed_up: bool,
    /// The engine had it once, with an undo history.
    loaded_once: bool,
    /// What the engine gave back of it was compared with the file.
    vouched: bool,
    /// The folders of whoever used it last, which it is saved within.
    files: Files,
    /// Not on disk yet: what to create.
    fresh: Option<Fresh>,
}

#[derive(Clone)]
struct Fresh {
    name: String,
    aspect_ratio: String,
}

/// What the engine page holds.
#[derive(Default)]
struct Slot {
    page: Option<PageId>,
    loaded: Option<String>,
    /// The folders its sources were looked for in. An agent with others must not
    /// see what this one was allowed.
    roots: Vec<PathBuf>,
    /// A command may have changed the project since the last save.
    unsaved: bool,
}

pub struct Summary {
    pub id: String,
    pub path: PathBuf,
}

/// Where the progress of a call goes.
pub type Reports = mpsc::UnboundedSender<Progress>;

/// Something to run on a project's page.
pub struct Request {
    pub method: &'static str,
    pub params: Value,
    /// It may change the project, so it ends with a save.
    pub writes: bool,
}

pub struct Outcome {
    pub result: CommandResult,
    /// What the agent should know beyond the result.
    pub notes: Vec<String>,
}

/// A source of a project that was not found on this machine.
#[derive(Debug, Clone, Serialize)]
pub struct Missing {
    pub asset_id: String,
    pub name: String,
}

pub struct Opened {
    pub id: String,
    pub path: PathBuf,
    pub document_id: String,
    pub missing: Vec<Missing>,
    pub notes: Vec<String>,
}

impl Projects {
    fn registry(&self) -> MutexGuard<'_, Registry> {
        lock(&self.0.registry)
    }

    /// Those an agent may know of.
    pub fn list(&self, scope: &Scope) -> Vec<Summary> {
        let mut list = self.all();
        list.retain(|open| scope.covers(&open.path));
        list
    }

    pub fn all(&self) -> Vec<Summary> {
        let summary = |open: &Open| Summary { id: open.id.clone(), path: open.path.clone() };
        self.registry().open.iter().map(summary).collect()
    }

    /// The project an id stands for, reopening one that was closed or that a
    /// previous run of the Companion knew. Not one outside the agent's folders.
    pub fn find(&self, app: &App, scope: &Scope, id: &str) -> Option<String> {
        let mut registry = self.registry();
        if let Some(open) = registry.open.iter().find(|open| open.id == id) {
            return scope.covers(&open.path).then(|| id.to_owned());
        }
        let mut by_document =
            registry.open.iter().filter(|open| open.document_id == id && scope.covers(&open.path));
        if let (Some(open), None) = (by_document.next(), by_document.next()) {
            return Some(open.id.clone());
        }
        let known = &registry.remembered(app).projects;
        let path = known.iter().find(|known| known.id == id)?.path.clone();
        // It was let in before, but the allowed folders may have changed since.
        let path = scope.files.read_path(&path.to_string_lossy()).ok()?;
        registry.open.push(Open::new(id.to_owned(), path, scope.files.clone()));
        Some(id.to_owned())
    }

    pub fn answers_to(&self, project: &str, id: &str) -> bool {
        let registry = self.registry();
        let open = registry.open.iter().find(|open| open.id == project);
        open.is_some_and(|open| open.id == id || open.document_id == id)
    }

    fn get(&self, id: &str) -> Result<Open> {
        let registry = self.registry();
        registry.open.iter().find(|open| open.id == id).cloned().ok_or_else(|| {
            ApiError::not_found(format!(
                "The project \"{id}\" was closed. Open it again with open_project."
            ))
        })
    }

    fn update(&self, id: &str, change: impl FnOnce(&mut Open)) {
        if let Some(open) = self.registry().open.iter_mut().find(|open| open.id == id) {
            change(open);
        }
    }

    /// The project on disk an agent used last.
    pub fn current(&self, app: &App, agent: &str) -> Option<String> {
        let mut registry = self.registry();
        let current = &registry.remembered(app).current;
        current.iter().find(|(id, _)| id == agent).map(|(_, project)| project.clone())
    }

    pub fn set_current(&self, app: &App, agent: &str, project: Option<&str>) {
        let mut registry = self.registry();
        let current = &mut registry.remembered(app).current;
        let known = current.iter().find(|(id, _)| id == agent).map(|(_, project)| project.as_str());
        if known == project {
            return;
        }
        current.retain(|(id, _)| id != agent);
        current.extend(project.map(|project| (agent.to_owned(), project.to_owned())));
        let excess = current.len().saturating_sub(REMEMBERED);
        current.drain(..excess);
        registry.write_remembered(app);
    }

    pub fn opened_from(&self, path: &Path) -> Option<String> {
        let registry = self.registry();
        registry.open.iter().find(|open| open.path == path).map(|open| open.id.clone())
    }

    /// Start a new project and give it its file.
    pub async fn create(
        &self,
        app: &App,
        scope: &Scope,
        path: PathBuf,
        name: &str,
        aspect_ratio: &str,
        progress: &Reports,
    ) -> Result<Opened> {
        let fresh = Fresh { name: name.to_owned(), aspect_ratio: aspect_ratio.to_owned() };
        self.add(app, scope, path, Some(fresh), progress).await
    }

    /// Open a file that went through the jail, or come back to it.
    pub async fn open(
        &self,
        app: &App,
        scope: &Scope,
        path: PathBuf,
        progress: &Reports,
    ) -> Result<Opened> {
        match self.opened_from(&path) {
            Some(id) => self.load(app, scope, &id, progress).await,
            None => self.add(app, scope, path, None, progress).await,
        }
    }

    async fn add(
        &self,
        app: &App,
        scope: &Scope,
        path: PathBuf,
        fresh: Option<Fresh>,
        progress: &Reports,
    ) -> Result<Opened> {
        let id = self.registry().add(app, scope, path, fresh);
        let opened = self.load(app, scope, &id, progress).await;
        if opened.is_err() {
            let mut registry = self.registry();
            registry.open.retain(|open| open.id != id);
            registry.remembered(app).projects.retain(|known| known.id != id);
            registry.write_remembered(app);
        }
        opened
    }

    async fn load(&self, app: &App, scope: &Scope, id: &str, progress: &Reports) -> Result<Opened> {
        let (id, scope, progress) = (id.to_owned(), scope.clone(), progress.clone());
        detached(app, move |app, mut gone| async move {
            let projects = &app.agent.projects;
            let mut slot = until(&mut gone, projects.0.slot.clone().lock_owned()).await?;
            let mut notes = Vec::new();
            let ready = projects.prepare(&app, &scope, &mut slot, &id, &progress, &mut notes);
            until(&mut gone, ready).await??;
            let Open { path, document_id, .. } = projects.get(&id)?;
            let project = path.clone();
            let missing = blocking(move || {
                Ok(missing_from(&scope, &project, &document::read(&project).unwrap_or_default()))
            })
            .await?;
            Ok(Opened { id, path, document_id, missing, notes })
        })
        .await
    }

    /// Save what is pending and let go of a project. Its id keeps working: using
    /// it opens the file again.
    pub async fn close(&self, app: &App, id: &str) -> Result<Vec<String>> {
        let id = id.to_owned();
        detached(app, move |app, mut gone| async move {
            let projects = &app.agent.projects;
            let mut slot = until(&mut gone, projects.0.slot.clone().lock_owned()).await?;
            let mut notes = Vec::new();
            if slot.loaded.as_deref() == Some(&id) {
                if let Some(page) = slot.page {
                    projects.refuse_while_rendering(page, "close the project")?;
                }
                if slot.unsaved {
                    notes.extend(projects.save(&app, &mut slot).await?);
                }
                slot.loaded = None;
            }
            projects.registry().open.retain(|open| open.id != id);
            Ok(notes)
        })
        .await
    }

    /// Run something on a project, and save what it changed.
    pub async fn run(
        &self,
        app: &App,
        scope: &Scope,
        id: &str,
        request: Request,
        progress: &Reports,
    ) -> Result<Outcome> {
        let (id, scope, progress) = (id.to_owned(), scope.clone(), progress.clone());
        detached(app, move |app, mut gone| async move {
            let projects = &app.agent.projects;
            let mut slot = until(&mut gone, projects.0.slot.clone().lock_owned()).await?;
            let mut notes = Vec::new();
            let mut retried = false;
            loop {
                let ready = projects.prepare(&app, &scope, &mut slot, &id, &progress, &mut notes);
                let page = until(&mut gone, ready).await??;
                let params = request.params.clone();
                let work = async {
                    if request.writes {
                        projects.vouch(&app, page, &id).await?;
                        slot.unsaved = true;
                    }
                    app.hub.request(page, request.method, params, Some(progress.clone())).await
                };
                let answer = match until(&mut gone, work).await {
                    Ok(answer) => answer,
                    Err(cancelled) => {
                        // The page may have done half of it. The agent is gone, so
                        // nobody is left to tell should the save fail too.
                        if slot.unsaved && app.hub.page(page).is_some() {
                            let _ = projects.save(&app, &mut slot).await;
                        }
                        return Err(cancelled);
                    }
                };
                if app.hub.page(page).is_none() {
                    // The file still holds the project as it was before this
                    // call, so starting over cannot apply an edit twice. Once
                    // only: a call that kills the engine would kill the next.
                    *slot = Slot::default();
                    if retried {
                        return Err(ApiError::new(
                            "engine_gone",
                            "The background editor stopped twice during this call. The project is \
                             as it was before it, saved in its file. Try a smaller step.",
                        )
                        .status(502));
                    }
                    retried = true;
                    continue;
                }
                let mutated = answer.as_ref().is_ok_and(|result| result.mutated);
                slot.unsaved |= mutated;
                // After a failure too: half of the work may be done.
                let saved =
                    if slot.unsaved { projects.save(&app, &mut slot).await } else { Ok(None) };
                let result = answer?;
                match saved {
                    Ok(None) => {}
                    Ok(Some(conflict)) => {
                        return Err(ApiError::new("project_conflict", conflict)
                            .details(json!({ "applied": true, "result": result.data }))
                            .status(409));
                    }
                    // An earlier change still waits to be saved. That must not
                    // take reading away, copying the project elsewhere included.
                    Err(err) if !request.writes && !mutated => notes.push(err.message),
                    Err(err) => return Err(err),
                }
                return Ok(Outcome { result, notes });
            }
        })
        .await
    }

    /// Load a project and keep it loaded until the guard goes.
    pub async fn begin_render(
        &self,
        app: &App,
        scope: &Scope,
        id: &str,
        job: &str,
        progress: &Reports,
    ) -> Result<(RenderGuard, Vec<String>)> {
        let (id, job, scope, progress) =
            (id.to_owned(), job.to_owned(), scope.clone(), progress.clone());
        detached(app, move |app, mut gone| async move {
            let projects = &app.agent.projects;
            let mut slot = until(&mut gone, projects.0.slot.clone().lock_owned()).await?;
            let mut notes = Vec::new();
            let ready = projects.prepare(&app, &scope, &mut slot, &id, &progress, &mut notes);
            let page = until(&mut gone, ready).await??;
            Ok((projects.mark_rendering(page, &job)?, notes))
        })
        .await
    }

    /// One render per page: two would fight over the same encoder and finish
    /// later than one after the other.
    pub fn mark_rendering(&self, page: PageId, job: &str) -> Result<RenderGuard> {
        self.refuse_while_rendering(page, "start another render")?;
        self.rendering().insert(page, job.to_owned());
        Ok(RenderGuard { projects: self.clone(), page })
    }

    fn rendering(&self) -> MutexGuard<'_, HashMap<PageId, String>> {
        lock(&self.0.rendering)
    }

    fn refuse_while_rendering(&self, page: PageId, wish: &str) -> Result<()> {
        let rendering = self.rendering();
        let Some(job) = rendering.get(&page) else { return Ok(()) };
        Err(ApiError::new(
            "render_running",
            format!(
                "Cannot {wish} while {job} is rendering. Wait for it with get_job \
                 {{\"job_id\": \"{job}\", \"wait_seconds\": 50}}, or stop it with cancel_job."
            ),
        )
        .details(json!({ "job_id": job }))
        .status(409))
    }

    /// Have the project loaded in the engine, whatever it takes.
    async fn prepare(
        &self,
        app: &App,
        scope: &Scope,
        slot: &mut Slot,
        id: &str,
        progress: &Reports,
        notes: &mut Vec<String>,
    ) -> Result<PageId> {
        let page = app.engine.ensure().await?;
        if slot.page != Some(page) {
            *slot = Slot { page: Some(page), ..Slot::default() };
        }
        let mut open = self.get(id)?;
        if slot.loaded.as_deref() == Some(id) && slot.roots == scope.files.roots() {
            let settled = open.edited || slot.unsaved || self.rendering().contains_key(&page);
            if settled || !changed_on_disk(&open).await {
                return Ok(page);
            }
            notes.push(
                "The file changed on disk since your last call: this is the new version.".into(),
            );
        } else {
            self.refuse_while_rendering(page, "switch to another project")?;
            if slot.unsaved {
                notes.extend(self.save(app, slot).await?);
                // A conflict moved the other project to another file, never this
                // one, but what we know of this one must still be current.
                open = self.get(id)?;
                if !scope.covers(&open.path) {
                    return Err(ApiError::not_found("The project was moved."));
                }
            }
            if open.loaded_once {
                notes.push(
                    "The project was loaded again from its file: its undo history from before \
                     this call is gone."
                        .into(),
                );
            }
        }
        slot.loaded = None;
        self.update(id, |open| open.files = scope.files.clone());
        notes.extend(self.load_into(app, scope, page, &open, progress).await?);
        slot.loaded = Some(id.to_owned());
        slot.roots = scope.files.roots().to_vec();
        if open.fresh.is_some() {
            slot.unsaved = true;
            self.save(app, slot).await?;
        }
        Ok(page)
    }

    /// Returns what is wrong with sources that were found but do not fit.
    async fn load_into(
        &self,
        app: &App,
        scope: &Scope,
        page: PageId,
        open: &Open,
        progress: &Reports,
    ) -> Result<Vec<String>> {
        let params = if let Some(fresh) = &open.fresh {
            json!({
                "document": null,
                "name": fresh.name,
                "aspectRatio": fresh.aspect_ratio,
                "media": [],
            })
        } else {
            let (path, scope) = (open.path.clone(), scope.clone());
            let (text, outline, known, media) = blocking(move || {
                let text = document::read(&path)?;
                let outline = document::outline(&text)?;
                let known = document::fingerprint(&text);
                let media = register(&scope, &path, &outline);
                Ok((text, outline, known, media))
            })
            .await?;
            self.update(&open.id, |open| {
                // The original to keep is the last version not written by us.
                open.backed_up &= open.known == Some(known);
                open.known = Some(known);
                open.document_id = outline.id;
                open.edited = false;
                open.vouched = false;
            });
            let name = open.path.file_stem().unwrap_or_default().to_string_lossy();
            json!({ "document": text, "name": name, "media": media })
        };
        // The engine reads every source again, which can take a while.
        let progress = Some(progress.clone());
        let answer = app.hub.request(page, "project.load", params, progress).await?;
        self.update(&open.id, |open| open.loaded_once = true);
        let problems = answer.data["problems"].as_array().into_iter().flatten();
        Ok(problems.filter_map(Value::as_str).map(str::to_owned).collect())
    }

    /// Before the first change to a file: make sure that the engine holds all of
    /// it, so that saving loses nothing. A file from a newer editor may have more.
    async fn vouch(&self, app: &App, page: PageId, id: &str) -> Result<()> {
        let open = self.get(id)?;
        if open.vouched {
            return Ok(());
        }
        let held = app.hub.request(page, "project.serialize", json!({}), None).await?;
        let held = document_of(&held)?;
        let lost = blocking(move || {
            // Deleted meanwhile: there is nothing left to lose.
            let file = document::read(&open.path).unwrap_or_default();
            Ok(document::dropped(&file, &held))
        })
        .await?;
        if lost.is_empty() {
            self.update(id, |open| open.vouched = true);
            return Ok(());
        }
        Err(ApiError::new(
            "project_newer",
            format!(
                "Nothing was changed. This project was saved by a newer SelfCut than the one in \
                 this Companion, which would lose part of it: {}. Update the Companion, or ask the \
                 user to open the project in their browser and edit it there as \"live\". A copy \
                 made with save_project_as can be edited, without that part.",
                lost.join(", ")
            ),
        )
        .status(409))
    }

    /// Write the loaded project to its file. `Some` tells of a file that changed
    /// under it, and where the project went instead.
    async fn save(&self, app: &App, slot: &mut Slot) -> Result<Option<String>> {
        let (Some(page), Some(id)) = (slot.page, slot.loaded.clone()) else { return Ok(None) };
        let Ok(open) = self.get(&id) else {
            // Its creation failed, there is nothing to save it for.
            *slot = Slot { page: slot.page, ..Slot::default() };
            return Ok(None);
        };
        let asked = app.hub.request(page, "project.serialize", json!({}), None);
        let Ok(answer) = tokio::time::timeout(SAVE_TIMEOUT, asked).await else {
            *slot = Slot::default();
            app.engine.shutdown().await;
            return Err(ApiError::new(
                "engine_hung",
                "The background editor stopped answering and was restarted. The project is as it \
                 was before this call.",
            )
            .status(502));
        };
        let text = document_of(&answer?)?;
        let known = document::fingerprint(&text);
        if open.known == Some(known) {
            slot.unsaved = false;
            return Ok(None);
        }
        let backups = app.config.state_dir.join("backups");
        let document_id = document::outline(&text)?.id;
        let written = blocking(move || write(&backups, &open, &text)).await?;
        slot.unsaved = false;
        self.update(&id, |open| {
            open.known = Some(known);
            open.document_id = document_id;
            // An empty project just created is nobody's work yet.
            open.edited = open.fresh.take().is_none();
            open.backed_up = true;
            open.vouched = true;
            if let Written::Beside(path) = &written {
                open.path.clone_from(path);
            }
        });
        let Written::Beside(beside) = written else { return Ok(None) };
        self.registry().remember(app, &id);
        Ok(Some(format!(
            "The change was applied, do not repeat it. But the file of \"{id}\" was changed by \
             someone else since you opened it, so it was left alone and your version was saved to \
             {}. \"{id}\" now stands for that file. To work on the other version, call \
             open_project on the original path.",
            beside.display()
        )))
    }

    /// The document of a project, as the engine holds it.
    pub async fn serialize(
        &self,
        app: &App,
        scope: &Scope,
        id: &str,
        progress: &Reports,
    ) -> Result<(String, Vec<String>)> {
        let request = Request { method: "project.serialize", params: json!({}), writes: false };
        let outcome = self.run(app, scope, id, request, progress).await?;
        Ok((document_of(&outcome.result)?, outcome.notes))
    }

    /// A copy was written elsewhere: a file that cannot be saved to must not
    /// hold every other project back any longer.
    pub async fn copied(&self, id: &str) {
        let mut slot = self.0.slot.lock().await;
        if slot.loaded.as_deref() == Some(id) {
            slot.unsaved = false;
        }
    }
}

/// Keeps a project loaded for the length of a render.
pub struct RenderGuard {
    projects: Projects,
    pub page: PageId,
}

impl Drop for RenderGuard {
    fn drop(&mut self) {
        self.projects.rendering().remove(&self.page);
    }
}

impl Open {
    fn new(id: String, path: PathBuf, files: Files) -> Self {
        Self {
            id,
            path,
            document_id: String::new(),
            known: None,
            edited: false,
            backed_up: false,
            loaded_once: false,
            vouched: false,
            files,
            fresh: None,
        }
    }
}

impl Registry {
    fn file(app: &App) -> PathBuf {
        app.config.state_dir.join("agent-projects.json")
    }

    fn remembered(&mut self, app: &App) -> &mut Remembered {
        self.remembered.get_or_insert_with(|| {
            let text = std::fs::read_to_string(Self::file(app)).unwrap_or_default();
            serde_json::from_str(&text).unwrap_or_default()
        })
    }

    /// Give a file the id agents use for it: readable, and the same each time.
    fn add(&mut self, app: &App, scope: &Scope, path: PathBuf, fresh: Option<Fresh>) -> String {
        let known = self.remembered(app).projects.iter().find(|known| known.path == path);
        let id = known.map(|known| known.id.clone()).unwrap_or_else(|| {
            let base = slug(&path);
            let taken = |id: &str| {
                self.open.iter().any(|open| open.id == id)
                    || self
                        .remembered
                        .iter()
                        .flat_map(|remembered| &remembered.projects)
                        .any(|known| known.id == id)
            };
            (1u32..)
                .map(|n| if n == 1 { base.clone() } else { format!("{base}-{n}") })
                .find(|id| !taken(id))
                .expect("fewer than 4 billion projects")
        });
        self.open.push(Open { fresh, ..Open::new(id.clone(), path, scope.files.clone()) });
        self.remember(app, &id);
        id
    }

    fn remember(&mut self, app: &App, id: &str) {
        let open = self.open.iter().find(|open| open.id == id);
        let Some(path) = open.map(|open| open.path.clone()) else { return };
        let remembered = &mut self.remembered(app).projects;
        remembered.retain(|known| known.id != id && known.path != path);
        remembered.push(Known { id: id.to_owned(), path });
        let excess = remembered.len().saturating_sub(REMEMBERED);
        remembered.drain(..excess);
        self.write_remembered(app);
    }

    /// A convenience, not data: failing to write it costs an `open_project`.
    fn write_remembered(&mut self, app: &App) {
        let text = serde_json::to_string(self.remembered(app)).unwrap_or_default();
        let _ = private_dir(&app.config.state_dir)
            .and_then(|()| write_private(&Self::file(app), text.as_bytes()));
    }
}

/// `Summer trip.selfcut` gives `summer-trip`.
fn slug(path: &Path) -> String {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    let words = stem.split(|c: char| !c.is_alphanumeric()).filter(|word| !word.is_empty());
    let slug: String = words.collect::<Vec<_>>().join("-").chars().take(40).collect();
    match slug.as_str() {
        // "live" is the user's tab.
        "" | "live" => "project".to_owned(),
        _ => slug,
    }
}

enum Written {
    InPlace,
    /// The file was not the one we knew: the project went next to it.
    Beside(PathBuf),
}

fn write(backups: &Path, open: &Open, text: &str) -> Result<Written> {
    let failed = |path: &Path, err: std::io::Error| {
        ApiError::new(
            "save_failed",
            format!(
                "The project could not be saved to {}: {err}. The change is still in the editor. \
                 Put it elsewhere with save_project_as, or make another edit once the file can be \
                 written.",
                path.display()
            ),
        )
        .status(500)
    };
    // One that is there but cannot be read is someone else's by now.
    let on_disk = match document::read(&open.path) {
        Ok(text) => Some(document::fingerprint(&text)),
        Err(_) if open.path.is_file() => Some(Hash::default()),
        Err(_) => None,
    };
    // Asked again at each save: a link swapped in since must not lead us out.
    let allowed = |path: &Path, replace| open.files.write_path(&path.to_string_lossy(), replace);
    if open.fresh.is_some() || on_disk.is_none() {
        // Whatever appeared there meanwhile is not ours to replace.
        let path = allowed(&open.path, false)?;
        document::create(&path, text).map_err(|err| failed(&path, err))?;
        return Ok(Written::InPlace);
    }
    if on_disk != open.known {
        let dir = open.path.parent().unwrap_or(Path::new("."));
        let stem = open.path.file_stem().unwrap_or_default().to_string_lossy();
        let stem = format!("{stem} (agent version)");
        let beside = allowed(&document::free_name(dir, &stem, document::EXTENSION), false)?;
        document::create(&beside, text).map_err(|err| failed(&beside, err))?;
        return Ok(Written::Beside(beside));
    }
    let path = allowed(&open.path, true)?;
    if !open.backed_up {
        document::back_up(backups, &path).map_err(|err| failed(&path, err))?;
    }
    document::replace(&path, text).map_err(|err| failed(&path, err))?;
    Ok(Written::InPlace)
}

async fn changed_on_disk(open: &Open) -> bool {
    let (path, known) = (open.path.clone(), open.known);
    // Deleted or unreadable: what the engine holds is all there is.
    blocking(move || Ok(known != Some(document::fingerprint(&document::read(&path)?))))
        .await
        .unwrap_or(false)
}

/// Where the sources of a project are, in the order it names them.
fn locate(scope: &Scope, project: &Path, outline: &Outline) -> Vec<Option<PathBuf>> {
    let wanted = outline.sources.iter().map(|(_, source)| Wanted {
        name: &source.name,
        size: source.size,
        last_modified: source.last_modified as i64,
    });
    scope.media.locate(&wanted.collect::<Vec<_>>(), project.parent())
}

/// The sources that were found, in the shape `project.load` takes.
fn register(scope: &Scope, project: &Path, outline: &Outline) -> Vec<Value> {
    let found = locate(scope, project, outline);
    let ids = outline.sources.iter().map(|(id, _)| id);
    let (ids, paths): (Vec<_>, Vec<_>) =
        ids.zip(found).filter_map(|(id, path)| Some((id, path?))).unzip();
    let items = scope.media.register_all(&paths);
    let media = ids.into_iter().zip(items);
    media.filter_map(|(id, item)| Some(json!({ "assetId": id, "item": item? }))).collect()
}

/// Sources that opening this document from `project` would not find.
pub fn missing_from(scope: &Scope, project: &Path, text: &str) -> Vec<Missing> {
    let Ok(outline) = document::outline(text) else { return Vec::new() };
    let found = locate(scope, project, &outline);
    let missing = outline.sources.into_iter().zip(found).filter(|(_, path)| path.is_none());
    missing.map(|((asset_id, source), _)| Missing { asset_id, name: source.name }).collect()
}

pub fn document_of(result: &CommandResult) -> Result<String> {
    result.data["document"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| ApiError::internal("The editor did not return the project."))
}

pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|_| Err(ApiError::internal("The Companion failed on this file.")))
}

/// Run work that must reach its end once begun, even when the agent hangs up in
/// the middle: an edit the engine made still has to reach the file. The work is
/// told through the receiver, and drops what can be dropped.
async fn detached<T, F, Fut>(app: &App, work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce(App, oneshot::Receiver<()>) -> Fut + Send + 'static,
    Fut: Future<Output = Result<T>> + Send,
{
    let (_alive, gone) = oneshot::channel::<()>();
    let app = app.clone();
    let task = tokio::spawn(async move {
        let _busy = app.activity.begin();
        let _hold = app.engine.hold();
        work(app.clone(), gone).await
    });
    task.await.unwrap_or_else(|_| Err(ApiError::internal("The Companion failed on this call.")))
}

/// Give up on `work` when the agent is gone. Not to be called again after that.
async fn until<T>(gone: &mut oneshot::Receiver<()>, work: impl Future<Output = T>) -> Result<T> {
    tokio::select! {
        biased;
        _ = gone => Err(ApiError::new("cancelled", "The call was cancelled.")),
        done = work => Ok(done),
    }
}
