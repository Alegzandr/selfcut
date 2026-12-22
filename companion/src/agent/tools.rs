//! What each tool does.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use super::jobs::{self, Render, Status};
use super::projects::{self, Opened, Request, blocking, missing_from};
use super::schema::{CATALOG, validate};
use super::scope::Scope;
use super::state::{self, Live, Target};
use super::{AgentCall, document};
use crate::app::App;
use crate::error::{ApiError, Result};
use crate::files::{canonical, clean_name, file_exists};
use crate::hub::{Access, AgentInfo, CommandImage, CommandResult, PageId, Progress};
use crate::log::timestamp;
use crate::media::MediaItem;
use crate::util::to_ms;

const DEFAULT_WAIT: u64 = 25;
/// A folder with more than this is not something an agent can read anyway.
const LISTED: usize = 500;
const VISITED: usize = 20_000;
const DEPTH: usize = 4;
/// Serializing takes an instant. A tab that does not is asleep or gone.
const TAB_PATIENCE: Duration = Duration::from_secs(10);

/// What a tool answers when it worked.
#[derive(Default)]
pub struct Reply {
    pub data: Value,
    pub images: Vec<CommandImage>,
    pub notes: Vec<String>,
    /// The project it was about.
    pub project: Option<String>,
}

impl From<Value> for Reply {
    fn from(data: Value) -> Self {
        Self { data, ..Self::default() }
    }
}

struct Call<'a> {
    app: &'a App,
    scope: Scope,
    agent: &'a AgentInfo,
    progress: mpsc::UnboundedSender<Progress>,
}

pub async fn run(
    app: &App,
    request: AgentCall,
    progress: mpsc::UnboundedSender<Progress>,
) -> Result<Reply> {
    let AgentCall { tool, arguments, client, roots } = request;
    let call = Call { app, scope: Scope::new(app, roots)?, agent: &client, progress };
    call.run(&tool, arguments).await.map_err(|error| call.spare_the_job(error))
}

impl Call<'_> {
    async fn run(&self, tool: &str, arguments: Value) -> Result<Reply> {
        let call = self;
        if let Some(engine) = CATALOG.engine_tool(tool) {
            return call.engine_tool(tool, engine.read_only, arguments).await;
        }
        let Some(definition) = CATALOG.companion_tool(tool) else {
            return Err(ApiError::new(
                "unknown_tool",
                format!("Unknown tool \"{tool}\". The tools are: {}.", CATALOG.names().join(", ")),
            ));
        };
        let arguments = validate(definition, arguments)?;
        match tool {
            "companion_status" => call.companion_status().await,
            "list_projects" => call.list_projects().await,
            "create_project" => call.create_project(parse(arguments)?).await,
            "open_project" => call.open_project(parse(arguments)?).await,
            "close_project" => call.close_project(parse(arguments)?).await,
            "save_project_as" => call.save_project_as(parse(arguments)?).await,
            "list_media" => call.list_media(parse(arguments)?).await,
            "import_media" => call.import_media(parse(arguments)?).await,
            "relink_media" => call.relink_media(parse(arguments)?).await,
            "render_project" => call.render_project(parse(arguments)?).await,
            "get_job" => call.get_job(parse(arguments)?).await,
            "cancel_job" => call.cancel_job(parse(arguments)?).await,
            "list_jobs" => Ok(json!({ "jobs": call.visible_jobs() }).into()),
            _ => Err(ApiError::internal(format!("{tool} is listed but not implemented."))),
        }
    }
}

#[derive(Deserialize)]
struct CreateProject {
    name: String,
    aspect_ratio: Option<String>,
    path: Option<String>,
}

#[derive(Deserialize)]
struct OpenProject {
    path: String,
}

#[derive(Deserialize)]
struct OfProject {
    project: Option<String>,
}

#[derive(Deserialize)]
struct SaveProjectAs {
    path: String,
    #[serde(default)]
    overwrite: bool,
    project: Option<String>,
}

#[derive(Deserialize)]
struct ListMedia {
    directory: String,
    #[serde(default)]
    recursive: bool,
}

#[derive(Deserialize)]
struct ImportMedia {
    paths: Vec<String>,
    place: Option<String>,
    project: Option<String>,
}

#[derive(Deserialize)]
struct RelinkMedia {
    asset_id: String,
    path: String,
    project: Option<String>,
}

#[derive(Deserialize)]
struct RenderProject {
    preset: Option<String>,
    native_format: Option<String>,
    resolution: Option<String>,
    range: Option<Range>,
    normalize: Option<bool>,
    path: Option<String>,
    #[serde(default)]
    overwrite: bool,
    wait_seconds: Option<f64>,
    project: Option<String>,
}

#[derive(Deserialize)]
struct Range {
    start_ms: f64,
    end_ms: f64,
}

#[derive(Deserialize)]
struct JobCall {
    job_id: String,
    wait_seconds: Option<f64>,
}

/// The schema has already been checked, so this only fails if the two differ.
fn parse<T: DeserializeOwned>(arguments: Map<String, Value>) -> Result<T> {
    serde_json::from_value(Value::Object(arguments))
        .map_err(|err| ApiError::new("invalid_arguments", format!("Invalid arguments: {err}.")))
}

impl Call<'_> {
    fn projects(&self) -> &projects::Projects {
        &self.app.agent.projects
    }

    fn jobs(&self) -> &jobs::Jobs {
        &self.app.agent.jobs
    }

    fn resolve(&self, project: Option<&str>) -> Result<Target> {
        self.app.agent.resolve(self.app, &self.scope, &self.agent.id, project)
    }

    /// The renders this agent may know of: those that go to its folders.
    fn visible_jobs(&self) -> Vec<Status> {
        let mut jobs = self.jobs().list();
        jobs.retain(|job| self.scope.covers(&job.path));
        jobs
    }

    fn sees_job(&self, id: &str) -> bool {
        self.visible_jobs().iter().any(|job| job.job_id == id)
    }

    /// The render of an agent with other folders is in the way, and there is no
    /// use in sending this one after a job it cannot follow.
    fn spare_the_job(&self, error: ApiError) -> ApiError {
        let job = error.details.as_ref().and_then(|details| details["job_id"].as_str());
        if error.code != "render_running" || job.is_none_or(|job| self.sees_job(job)) {
            return error;
        }
        ApiError::new(
            "render_running",
            "Another agent is rendering in the background editor. Try again in a minute.",
        )
        .status(409)
    }

    async fn engine_tool(&self, name: &str, read_only: bool, arguments: Value) -> Result<Reply> {
        let mut arguments = match arguments {
            Value::Null => Map::new(),
            Value::Object(map) => map,
            _ => {
                return Err(ApiError::new(
                    "invalid_arguments",
                    format!("The arguments of {name} must be an object."),
                ));
            }
        };
        let project = match arguments.remove("project") {
            None | Some(Value::Null) => None,
            Some(Value::String(id)) => Some(id),
            Some(_) => {
                return Err(ApiError::new(
                    "invalid_arguments",
                    "`project` must be a string: \"live\" or an id from list_projects.",
                ));
            }
        };
        let target = self.resolve(project.as_deref())?;
        let params = json!({ "name": name, "args": arguments, "agent": self.agent });
        self.request(&target, "command", params, !read_only).await
    }

    /// Ask the page that holds a project, wherever that is.
    async fn request(
        &self,
        target: &Target,
        method: &'static str,
        params: Value,
        writes: bool,
    ) -> Result<Reply> {
        let (CommandResult { data, images, .. }, notes) = match target {
            Target::Live(live) => {
                let page = allowed(self.app, live, writes)?;
                let progress = Some(self.progress.clone());
                let answer = self.app.hub.request(page, method, params, progress).await;
                (answer.map_err(|error| explain_live(error, writes))?, Vec::new())
            }
            Target::Disk(id) => {
                let request = Request { method, params, writes };
                let outcome =
                    self.projects().run(self.app, &self.scope, id, request, &self.progress).await?;
                (outcome.result, outcome.notes)
            }
        };
        Ok(Reply { data, images, notes, project: Some(target.id().to_owned()) })
    }

    async fn companion_status(&self) -> Result<Reply> {
        let status = self.app.status().await;
        let browser = self.app.engine.browser();
        let scope = &self.scope;
        let running =
            self.visible_jobs().into_iter().filter(|job| job.state == jobs::State::Running);
        let mut notes = Vec::new();
        if browser.is_none() {
            notes.push(
                "No Chrome, Edge or Chromium was found: only the project open in the user's \
                 browser can be edited, files on disk cannot."
                    .into(),
            );
        }
        if status["ffmpeg"]["available"] != true {
            notes.push(
                "ffmpeg was not found: the presets render, the native formats do not.".into(),
            );
        }
        let data = json!({
            "version": crate::config::VERSION,
            "platform": status["platform"],
            "tabs": self.tabs(),
            "open_projects": self.open_projects(),
            "projects_without_a_tab": { "available": browser.is_some(), "browser": browser },
            "ffmpeg": status["ffmpeg"],
            "native_formats": status["formats"],
            "folders": { "projects": scope.projects_dir, "renders": scope.renders_dir },
            "allowed_folders": scope.files.roots(),
            "running_jobs": running.collect::<Vec<_>>(),
        });
        Ok(Reply { data, notes, ..Reply::default() })
    }

    /// The user's tabs. One that shut agents out is said to be there, no more.
    fn tabs(&self) -> Vec<Value> {
        let tabs = state::tabs(self.app);
        let several = tabs.len() > 1;
        let describe = |(index, tab): (usize, &crate::hub::PageInfo)| {
            if tab.access == Access::Off {
                return json!({ "access": "off" });
            }
            let live = state::live(tab);
            let project = tab.project.as_ref();
            // "live" is the tab used last. The others go by their project's id.
            let id = match project {
                Some(project) if several && index > 0 => project.id.as_str(),
                _ => "live",
            };
            json!({
                "id": id,
                "access": tab.access,
                "name": project.map(|project| &project.name),
                "duration_ms": project.map(|project| project.duration_ms),
                "clips": project.map(|project| project.clips),
                "current": self.is_current(&Target::Live(live)),
            })
        };
        tabs.iter().enumerate().map(describe).collect()
    }

    fn is_current(&self, target: &Target) -> bool {
        self.app.agent.is_current(self.app, &self.agent.id, target)
    }

    fn open_projects(&self) -> Vec<Value> {
        let describe = |open: projects::Summary| {
            let current = self.is_current(&Target::Disk(open.id.clone()));
            json!({ "id": open.id, "path": open.path, "current": current })
        };
        self.projects().list(&self.scope).into_iter().map(describe).collect()
    }

    async fn list_projects(&self) -> Result<Reply> {
        let dir = self.scope.projects_dir.clone();
        let open: Vec<_> =
            self.projects().list(&self.scope).into_iter().map(|open| open.path).collect();
        let folder = dir.clone();
        let files = blocking(move || {
            let mut files = Vec::new();
            for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                let path = entry.path();
                let Ok(meta) = entry.metadata() else { continue };
                if meta.is_file() && is_project(&path) && !open.contains(&path) {
                    files.push((meta.modified().ok(), describe_file(&path, &meta)));
                }
            }
            files.sort_by_key(|(modified, _)| std::cmp::Reverse(*modified));
            files.truncate(LISTED);
            Ok(files.into_iter().map(|(_, file)| file).collect::<Vec<_>>())
        })
        .await?;
        Ok(json!({
            "live": self.tabs(),
            "open": self.open_projects(),
            "projects_folder": dir,
            "files": files,
        })
        .into())
    }

    async fn create_project(&self, args: CreateProject) -> Result<Reply> {
        let path = match args.path {
            Some(path) => {
                must_be_project(&path)?;
                self.destination(&path, false).await.map_err(|error| {
                    if error.code != "file_exists" {
                        return error;
                    }
                    let message = "This file already exists. Open it with open_project, or give \
                                   the new project another path.";
                    ApiError::new("file_exists", message).status(409)
                })?
            }
            None => {
                let dir = &self.scope.projects_dir;
                let stem = clean_name(&args.name);
                self.new_path(&document::free_name(dir, &stem, document::EXTENSION))?
            }
        };
        let shape = args.aspect_ratio.as_deref().unwrap_or("16:9");
        let opened = self
            .projects()
            .create(self.app, &self.scope, path, args.name.trim(), shape, &self.progress)
            .await?;
        Ok(self.opened(opened))
    }

    async fn open_project(&self, args: OpenProject) -> Result<Reply> {
        must_be_project(&args.path)?;
        let path = self.scope.files.read_path(&args.path)?;
        let opened = self.projects().open(self.app, &self.scope, path, &self.progress).await?;
        let shown = state::in_a_tab(self.app, &opened.document_id);
        let mut reply = self.opened(opened);
        if shown {
            reply.notes.push(
                "The user has this project open in their browser too, as a separate copy: they \
                 will not see your edits, and saving there replaces this file. To edit what they \
                 see, use the project \"live\" instead."
                    .into(),
            );
        }
        Ok(reply)
    }

    fn opened(&self, opened: Opened) -> Reply {
        self.app.agent.set_current(self.app, &self.agent.id, &Target::Disk(opened.id.clone()));
        let mut notes = opened.notes;
        if !opened.missing.is_empty() {
            notes.push(
                "Some source files were not found, their clips show nothing. Find each one with \
                 list_media and point to it with relink_media."
                    .into(),
            );
        }
        Reply {
            data: json!({ "path": opened.path, "missing_media": opened.missing }),
            notes,
            project: Some(opened.id),
            ..Reply::default()
        }
    }

    async fn close_project(&self, args: OfProject) -> Result<Reply> {
        let Target::Disk(id) = self.resolve(args.project.as_deref())? else {
            return Err(ApiError::new(
                "not_yours_to_close",
                "This project is open in the user's browser: only they can close it.",
            ));
        };
        let notes = self.projects().close(self.app, &id).await?;
        self.app.agent.forget_current(self.app, &self.agent.id);
        let data = json!({ "closed": true });
        Ok(Reply { data, notes, project: Some(id), ..Reply::default() })
    }

    async fn save_project_as(&self, args: SaveProjectAs) -> Result<Reply> {
        must_be_project(&args.path)?;
        let target = self.resolve(args.project.as_deref())?;
        let path = self.destination(&args.path, args.overwrite).await?;
        if let Some(open) = self.projects().opened_from(&path) {
            return Err(ApiError::new(
                "project_open",
                if target.id() == open {
                    "This is the file the project is already saved to, after every edit.".to_owned()
                } else {
                    format!("This file is the open project \"{open}\". Close it first, or pick another path.")
                },
            )
            .status(409));
        }
        let (text, notes) = match &target {
            Target::Disk(id) => {
                self.projects().serialize(self.app, &self.scope, id, &self.progress).await?
            }
            Target::Live(live) => {
                let page = allowed(self.app, live, false)?;
                let answer = self.app.hub.request(page, "project.serialize", json!({}), None).await;
                let answer = answer.map_err(|error| explain_live(error, false))?;
                (projects::document_of(&answer)?, Vec::new())
            }
        };
        let backups = self.app.config.state_dir.join("backups");
        let (file, replace, scope) = (path.clone(), args.overwrite, self.scope.clone());
        let missing = blocking(move || {
            let written = if replace && file.exists() {
                document::back_up(&backups, &file).and_then(|_| document::replace(&file, &text))
            } else {
                document::create(&file, &text)
            };
            written.map_err(|err| cannot_write(&file, &err))?;
            Ok(missing_from(&scope, &file, &text))
        })
        .await?;
        if let Target::Disk(id) = &target {
            self.projects().copied(id).await;
        }
        let mut reply = Reply {
            data: json!({ "path": path, "missing_media": missing }),
            notes,
            project: Some(target.id().to_owned()),
            ..Reply::default()
        };
        if !missing.is_empty() {
            reply.notes.push(
                "A project file names its sources, it does not contain them. The Companion does \
                 not know where the missing ones are: whoever opens the copy will have to relink \
                 them."
                    .into(),
            );
        }
        Ok(reply)
    }

    async fn list_media(&self, args: ListMedia) -> Result<Reply> {
        let root = self.scope.files.read_path(&args.directory)?;
        if !root.is_dir() {
            return Err(ApiError::new(
                "not_a_directory",
                "`directory` is a file. Pass its folder.",
            ));
        }
        let files = self.scope.files.clone();
        let depth = if args.recursive { DEPTH } else { 0 };
        blocking(move || {
            let mut listed = Vec::new();
            let mut visited = 0;
            let mut truncated = false;
            let mut folders = Vec::new();
            let mut waiting = vec![(root.clone(), 0)];
            while let Some((dir, level)) = waiting.pop() {
                let mut entries: Vec<_> =
                    std::fs::read_dir(&dir).into_iter().flatten().flatten().collect();
                entries.sort_by_key(std::fs::DirEntry::file_name);
                let mut below = Vec::new();
                for entry in entries {
                    visited += 1;
                    if listed.len() == LISTED || visited > VISITED {
                        truncated = true;
                        break;
                    }
                    let path = entry.path();
                    let hidden = entry.file_name().to_string_lossy().starts_with('.');
                    // Not through links: one that points up would never end.
                    if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                        if hidden {
                        } else if level < depth {
                            below.push((path, level + 1));
                        } else {
                            folders.push(path);
                        }
                        continue;
                    }
                    if kind_of(&path).is_none() {
                        continue;
                    }
                    // The jail has the last word on each one.
                    let Ok(path) = files.read_path(&path.to_string_lossy()) else { continue };
                    let Ok(meta) = path.metadata() else { continue };
                    listed.push(describe_file(&path, &meta));
                }
                waiting.extend(below.into_iter().rev());
            }
            let mut notes = Vec::new();
            if truncated {
                notes
                    .push("Too many files, this is only the first part. List a sub-folder.".into());
            }
            folders.truncate(100);
            let data = json!({ "directory": root, "files": listed, "folders": folders });
            Ok(Reply { data, notes, ..Reply::default() })
        })
        .await
    }

    async fn import_media(&self, args: ImportMedia) -> Result<Reply> {
        let target = self.resolve(args.project.as_deref())?;
        let mut items = Vec::new();
        let mut problems = Vec::new();
        for path in &args.paths {
            match self.source(path) {
                Ok(item) => items.push(item),
                Err(error) => problems.push(format!("{path}: {}", error.message)),
            }
        }
        // All or nothing, so the agent knows what the library holds.
        if !problems.is_empty() {
            return Err(ApiError::new(
                "cannot_import",
                format!("Nothing was imported. {}", problems.join(" ")),
            ));
        }
        let place = args.place.as_deref().unwrap_or("none");
        let params = json!({ "items": items, "place": place, "agent": self.agent });
        self.request(&target, "media.import", params, true).await
    }

    async fn relink_media(&self, args: RelinkMedia) -> Result<Reply> {
        let target = self.resolve(args.project.as_deref())?;
        let item = self.source(&args.path)?;
        let params = json!({ "assetId": args.asset_id, "item": item, "agent": self.agent });
        self.request(&target, "media.relink", params, true).await
    }

    /// A file the editor may import, made available to it.
    fn source(&self, path: &str) -> Result<MediaItem> {
        let path = self.scope.files.read_path(path)?;
        if path.is_dir() {
            return Err(ApiError::new(
                "is_a_directory",
                "This is a folder. Call list_media and pass its files.",
            ));
        }
        if is_project(&path) {
            return Err(ApiError::new(
                "is_a_project",
                "This is a project, not a media file. Use open_project.",
            ));
        }
        if self.renders_to(&path) {
            return Err(ApiError::new(
                "render_running",
                "A render is about to replace this file. Wait for it to end.",
            )
            .status(409));
        }
        self.scope.media.register(&path)
    }

    async fn render_project(&self, args: RenderProject) -> Result<Reply> {
        let target = self.resolve(args.project.as_deref())?;
        if args.preset.is_some() && (args.native_format.is_some() || args.resolution.is_some()) {
            return Err(ApiError::new(
                "invalid_arguments",
                "`preset` already decides the format and the resolution. Give either `preset`, or \
                 `native_format` and `resolution`.",
            ));
        }
        if let Some(range) = &args.range
            && range.end_ms <= range.start_ms
        {
            return Err(ApiError::new(
                "invalid_arguments",
                "`range.end_ms` must be greater than `range.start_ms`.",
            ));
        }
        let resolution = args.resolution.as_deref().unwrap_or("1080");
        let mut params = json!({ "agent": self.agent });
        let (label, extension) = if let Some(native) = &args.native_format {
            let extension = self.native_extension(native).await?;
            params["native"] = json!(native);
            params["resolution"] = json!(resolution);
            (format!("{native}-{resolution}"), extension)
        } else {
            let preset = match args.preset {
                Some(preset) => preset,
                None => format!("{}-{resolution}", self.house_preset(&target).await?),
            };
            params["presetId"] = json!(preset);
            let extension = if preset.starts_with("mp3") { "mp3" } else { "mp4" };
            (preset, extension.to_owned())
        };
        params["range"] =
            args.range.map_or(Value::Null, |r| json!({ "startMs": r.start_ms, "endMs": r.end_ms }));
        if let Some(normalize) = args.normalize {
            params["normalize"] = json!(normalize);
        }

        let path = match &args.path {
            Some(path) => {
                must_end_with(path, &extension)?;
                let path = self.destination(path, args.overwrite).await?;
                if self.renders_to(&path) {
                    return Err(ApiError::new(
                        "render_running",
                        "Another render is already writing to this path. Pick another one.",
                    )
                    .status(409));
                }
                path
            }
            None => {
                let stem = format!("{} {}", self.name_of(&target), clean_name(&label));
                let dir = &self.scope.renders_dir;
                let promised = |path: &Path| self.renders_to(path);
                self.new_path(&document::free_name_unless(dir, &stem, &extension, promised))?
            }
        };

        let id = jobs::new_id();
        let (guard, notes) = match &target {
            Target::Disk(project) => {
                self.projects()
                    .begin_render(self.app, &self.scope, project, &id, &self.progress)
                    .await?
            }
            Target::Live(live) => {
                let page = allowed(self.app, live, false)?;
                (self.projects().mark_rendering(page, &id)?, Vec::new())
            }
        };
        let output = self.app.outputs.create(path.clone(), args.overwrite);
        params["outputId"] = json!(output);
        let project = target.id().to_owned();
        let render = Render { id: id.clone(), project, guard, params, output, path };
        self.jobs().start(self.app, render);

        // Hanging up before the job was even announced means "stop", since
        // nobody knows its name yet.
        let abandon = Abandon { jobs: self.jobs(), id: Some(id.clone()) };
        let status = self.wait(&id, args.wait_seconds.unwrap_or(DEFAULT_WAIT as f64)).await?;
        abandon.disarm();
        job_reply(status, notes)
    }

    /// What to render to when the agent has no opinion: the social preset of
    /// the project's own shape.
    async fn house_preset(&self, target: &Target) -> Result<&'static str> {
        let text = match target {
            Target::Disk(id) => {
                self.projects().serialize(self.app, &self.scope, id, &self.progress).await?.0
            }
            Target::Live(live) => {
                let page = allowed(self.app, live, false)?;
                let answer = self.app.hub.request(page, "project.serialize", json!({}), None).await;
                projects::document_of(&answer.map_err(|error| explain_live(error, false))?)?
            }
        };
        Ok(match document::outline(&text)?.aspect_ratio.as_str() {
            "9:16" => "tiktok",
            "1:1" => "square",
            "4:5" => "portrait45",
            _ => "youtube",
        })
    }

    async fn native_extension(&self, format: &str) -> Result<String> {
        let status = self.app.status().await;
        let formats = status["formats"].as_array().cloned().unwrap_or_default();
        if let Some(found) = formats.iter().find(|known| known["id"] == format) {
            return Ok(found["ext"].as_str().unwrap_or("mov").to_owned());
        }
        let known: Vec<_> = formats.iter().filter_map(|known| known["id"].as_str()).collect();
        Err(ApiError::new(
            "format_unavailable",
            if known.is_empty() {
                format!(
                    "{format} needs ffmpeg, which was not found on this machine. Render with a \
                     preset instead, such as youtube-1080."
                )
            } else {
                format!("This machine cannot produce {format}. It has: {}.", known.join(", "))
            },
        ))
    }

    fn name_of(&self, target: &Target) -> String {
        let name = match target {
            Target::Live(live) => {
                let page = self.app.hub.page(live.page);
                page.and_then(|page| page.project).map(|project| project.name)
            }
            Target::Disk(id) => {
                let open = self.projects().all().into_iter().find(|open| open.id == *id);
                open.and_then(|open| Some(open.path.file_stem()?.to_string_lossy().into_owned()))
            }
        };
        clean_name(&name.unwrap_or_default())
    }

    async fn wait(&self, id: &str, seconds: f64) -> Result<Status> {
        self.jobs().wait(id, Duration::from_secs_f64(seconds), &self.progress).await
    }

    async fn get_job(&self, args: JobCall) -> Result<Reply> {
        self.may_see(&args.job_id)?;
        let status = self.wait(&args.job_id, args.wait_seconds.unwrap_or(0.0)).await?;
        job_reply(status, Vec::new())
    }

    async fn cancel_job(&self, args: JobCall) -> Result<Reply> {
        self.may_see(&args.job_id)?;
        job_reply(self.jobs().cancel(&args.job_id).await?, Vec::new())
    }

    fn may_see(&self, job: &str) -> Result<()> {
        if self.sees_job(job) { Ok(()) } else { Err(jobs::unknown(job)) }
    }

    fn renders_to(&self, path: &Path) -> bool {
        let jobs = self.jobs().list();
        jobs.iter().any(|job| job.state == jobs::State::Running && job.path == path)
    }

    /// Under a name that is free, so there is nothing to replace.
    fn new_path(&self, path: &Path) -> Result<PathBuf> {
        self.scope.files.write_path(&path.to_string_lossy(), false)
    }

    /// Where a tool may write, for every path an agent chose. Replacing a file
    /// takes `overwrite`, and footage is not replaced at all.
    async fn destination(&self, path: &str, overwrite: bool) -> Result<PathBuf> {
        let path = self.scope.files.write_path(path, true)?;
        if !path.exists() {
            return Ok(path);
        }
        // As the file is really called, where case does not count.
        let path = canonical(&path).unwrap_or(path);
        let documents = if overwrite { self.live_documents().await } else { Vec::new() };
        let open: Vec<_> = self.projects().all().into_iter().map(|open| open.path).collect();
        let (file, media) = (path.clone(), self.app.media.clone());
        let used = blocking(move || {
            if media.is_source(&file) {
                return Ok(true);
            }
            if !overwrite {
                return Ok(false);
            }
            let open = open.iter().filter_map(|project| document::read(project).ok());
            Ok(open.chain(documents).any(|text| names(&text, &file)))
        })
        .await?;
        if used {
            return Err(ApiError::new(
                "is_a_source",
                format!(
                    "{} is footage that a project uses, and SelfCut never replaces that, with \
                     overwrite or without. Write to another path.",
                    path.display()
                ),
            )
            .status(409));
        }
        if overwrite { Ok(path) } else { Err(file_exists(&path)) }
    }

    /// The projects in the user's tabs. A file dropped on the editor comes
    /// without its path, so these are the only trace of where it is in use.
    async fn live_documents(&self) -> Vec<String> {
        let mut documents = Vec::new();
        for tab in state::tabs(self.app) {
            if tab.access == Access::Off {
                continue;
            }
            let asked = self.app.hub.request(tab.id, "project.serialize", json!({}), None);
            if let Ok(Ok(answer)) = tokio::time::timeout(TAB_PATIENCE, asked).await {
                documents.extend(projects::document_of(&answer));
            }
        }
        documents
    }
}

/// Cancels a render its caller never got to know about.
struct Abandon<'a> {
    jobs: &'a jobs::Jobs,
    id: Option<String>,
}

impl Abandon<'_> {
    fn disarm(mut self) {
        self.id = None;
    }
}

impl Drop for Abandon<'_> {
    fn drop(&mut self) {
        if let Some(id) = &self.id {
            self.jobs.abandon(id);
        }
    }
}

/// A failed render is an error of the call that learns of it: an agent that only
/// looks at `isError` must not take it for a file.
fn job_reply(status: Status, mut notes: Vec<String>) -> Result<Reply> {
    if let Some(error) = &status.error {
        return Err(ApiError::new(
            error.code.clone(),
            format!("{} failed: {}", status.job_id, error.message),
        )
        .details(json!({ "job": status })));
    }
    if status.state == jobs::State::Running {
        notes.push(format!(
            "Still rendering. Call get_job {{\"job_id\": \"{}\", \"wait_seconds\": 50}}.",
            status.job_id
        ));
    }
    let project = Some(status.project.clone());
    let data = serde_json::to_value(status).unwrap_or_default();
    Ok(Reply { data, notes, project, ..Reply::default() })
}

/// The tab decides and enforces. Asking first only makes for a better answer.
fn allowed(app: &App, live: &Live, writes: bool) -> Result<PageId> {
    let access = app.hub.page(live.page).map(|page| page.access);
    let (code, message) = match access {
        Some(Access::Edit) => return Ok(live.page),
        Some(Access::View) if !writes => return Ok(live.page),
        Some(Access::View) => (
            "access_view_only",
            "The user lets agents look at the project open in their browser, not change it. They \
             can allow it from the Companion menu in SelfCut. You can also work on a copy: \
             save_project_as, then open_project.",
        ),
        Some(Access::Off) => (
            "access_off",
            "The user does not let agents see the project open in their browser. They can allow \
             it from the Companion menu in SelfCut.",
        ),
        // Whatever the request answers will say it.
        None => return Ok(live.page),
    };
    Err(ApiError::new(code, message).status(403))
}

fn explain_live(mut error: ApiError, writes: bool) -> ApiError {
    if error.code == "page_gone" {
        error.message = if writes {
            "The user's tab was closed or lost its connection during the call, so the change may \
             or may not have been made. When it is back, look at the project before you try again."
        } else {
            "The user's tab was closed or lost its connection. Ask them to open SelfCut again, or \
             work on a file with open_project."
        }
        .into();
    }
    error
}

fn must_be_project(path: &str) -> Result<()> {
    if is_project(Path::new(path)) {
        return Ok(());
    }
    Err(ApiError::new("invalid_arguments", "`path` must end in .selfcut."))
}

fn must_end_with(path: &str, extension: &str) -> Result<()> {
    if extension_of(Path::new(path)) == extension {
        return Ok(());
    }
    Err(ApiError::new(
        "invalid_arguments",
        format!("`path` must end in .{extension} for this format."),
    ))
}

fn extension_of(path: &Path) -> String {
    path.extension().unwrap_or_default().to_string_lossy().to_lowercase()
}

fn is_project(path: &Path) -> bool {
    extension_of(path) == document::EXTENSION
}

/// Whether a project names this file as a source. By name and size, which is all
/// it says of one, and by name alone where it does not know the size.
fn names(project: &str, file: &Path) -> bool {
    let Ok(outline) = document::outline(project) else { return false };
    let size = file.metadata().map(|meta| meta.len()).unwrap_or_default();
    let name = file.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
    outline.sources.iter().any(|(_, source)| {
        source.name.to_lowercase() == name && (source.size == size || source.size == 0)
    })
}

/// How a file is presented. Whether it may be read is up to `Files`.
fn kind_of(path: &Path) -> Option<&'static str> {
    Some(match extension_of(path).as_str() {
        "mp4" | "m4v" | "mov" | "webm" | "mkv" | "ts" | "mts" | "m2ts" | "3gp" | "3g2" | "avi"
        | "wmv" | "asf" | "mpg" | "mpeg" | "vob" | "flv" | "mxf" | "ogv" => "video",
        "mp3" | "wav" | "m4a" | "aac" | "adts" | "ogg" | "oga" | "opus" | "flac" | "mka"
        | "weba" => "audio",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "bmp" | "svg" => "image",
        "srt" | "vtt" | "ass" | "ssa" => "subtitles",
        "cube" => "lut",
        document::EXTENSION => "project",
        _ => return None,
    })
}

fn describe_file(path: &Path, meta: &std::fs::Metadata) -> Value {
    json!({
        "path": path,
        "kind": kind_of(path),
        "size": meta.len(),
        "modified": meta.modified().ok().map(|time| timestamp(to_ms(time))),
    })
}

fn cannot_write(path: &Path, err: &std::io::Error) -> ApiError {
    ApiError::new("write_failed", format!("{} could not be written: {err}.", path.display()))
        .status(500)
}
