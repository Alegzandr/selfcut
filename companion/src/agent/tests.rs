//! The tools against pages made of closures: what is loaded where, what reaches
//! the disk, and what happens when a page goes away at the wrong time.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::{Notify, mpsc};

use super::{AgentCall, AgentEvent, call};
use crate::app::App;
use crate::error::{ApiError, Result};
use crate::files::canonical;
use crate::hub::{
    Access, AgentInfo, CommandImage, CommandResult, FromPage, PageEvent, PageId, Progress, Role,
};
use crate::testing;
use crate::util::lock;

/// An editor reduced to what the Companion can observe: a document it loads,
/// changes and gives back.
#[derive(Default)]
struct Editor {
    document: Mutex<Value>,
    saves: AtomicUsize,
    loads: AtomicUsize,
    /// Lets a render end.
    finish: Notify,
    /// Knows nothing of these fields, and gives a project back without them.
    unknown: Mutex<Vec<&'static str>>,
}

impl Editor {
    fn edits(document: &Value) -> Vec<String> {
        let edits = document["project"]["edits"].as_array().cloned().unwrap_or_default();
        edits.iter().map(|edit| edit.as_str().unwrap().to_owned()).collect()
    }

    fn change(&self, change: impl FnOnce(&mut Value)) {
        change(&mut lock(&self.document));
    }

    async fn answer(
        &self,
        app: &App,
        page: Option<PageId>,
        method: &str,
        params: Value,
        progress: mpsc::UnboundedSender<Progress>,
    ) -> Result<CommandResult> {
        let done = |data: Value, mutated| Ok(CommandResult { data, mutated, images: Vec::new() });
        match method {
            "project.load" => {
                self.loads.fetch_add(1, Ordering::SeqCst);
                let document = match params["document"].as_str() {
                    Some(text) => serde_json::from_str(text).unwrap(),
                    None => document(params["name"].as_str().unwrap(), &params["aspectRatio"]),
                };
                self.change(|current| *current = document);
                for unknown in &*lock(&self.unknown) {
                    self.change(|document| {
                        document.as_object_mut().unwrap().remove(*unknown);
                        for asset in document["assets"].as_array_mut().unwrap() {
                            asset.as_object_mut().unwrap().remove(*unknown);
                        }
                    });
                }
                done(Value::Null, false)
            }
            "project.serialize" => {
                let save = self.saves.fetch_add(1, Ordering::SeqCst);
                let document = lock(&self.document).to_string();
                // A clock that always moves, like the real one.
                let stamp = format!(r#""savedAt":"{save}""#);
                let document = document.replacen(r#""savedAt":"""#, &stamp, 1);
                done(json!({ "document": document, "name": "x" }), false)
            }
            "media.import" => {
                for item in params["items"].as_array().unwrap() {
                    let source = json!({ "name": item["name"], "size": item["size"], "lastModified": item["lastModified"] });
                    self.change(|document| {
                        let assets = document["assets"].as_array_mut().unwrap();
                        let id = format!("asset-{}", assets.len());
                        assets.push(json!({ "id": id, "source": source }));
                    });
                }
                done(json!({ "imported": params["items"].as_array().unwrap().len() }), true)
            }
            "media.relink" => {
                let (id, item) = (&params["assetId"], &params["item"]);
                self.change(|document| {
                    let assets = document["assets"].as_array_mut().unwrap();
                    let asset = assets.iter_mut().find(|asset| asset["id"] == *id).unwrap();
                    asset["source"] = json!({ "name": item["name"], "size": item["size"], "lastModified": item["lastModified"] });
                });
                done(Value::Null, true)
            }
            "render" => {
                progress.send(Progress { value: 0.5, message: Some("Encoding".into()) }).unwrap();
                self.finish.notified().await;
                let draft = app.outputs.draft(params["outputId"].as_str().unwrap())?;
                std::fs::write(draft.temp(), params.to_string()).unwrap();
                draft.commit()?;
                done(json!({ "width": 1920 }), false)
            }
            "command" => {
                let args = &params["args"];
                assert!(args.get("project").is_none(), "the page knows no `project`");
                match (params["name"].as_str().unwrap(), args["do"].as_str()) {
                    ("edit_timeline", what) => {
                        let text = args["text"].as_str().unwrap_or("?").to_owned();
                        self.change(|document| {
                            document["project"]["edits"].as_array_mut().unwrap().push(json!(text));
                        });
                        match what {
                            Some("hang") => std::future::pending().await,
                            Some("crash") => {
                                app.hub.remove(page.unwrap());
                                std::future::pending().await
                            }
                            Some("fail") => Err(ApiError::new("bad_operation", "No such clip.")),
                            _ => done(json!({ "text": text }), true),
                        }
                    }
                    ("preview_frames", _) => Ok(CommandResult {
                        data: json!({ "frames": 1 }),
                        images: vec![CommandImage {
                            mime_type: "image/jpeg".into(),
                            data: "AAAA".into(),
                            label: Some("0 ms".into()),
                        }],
                        mutated: false,
                    }),
                    _ => done(json!({ "edits": Self::edits(&lock(&self.document)) }), false),
                }
            }
            _ => Err(ApiError::new("unknown_method", method)),
        }
    }
}

fn document(name: &str, shape: &Value) -> Value {
    json!({
        "format": "selfcut-project",
        "version": 1,
        "savedAt": "",
        "project": { "id": format!("id-{name}"), "name": name, "aspectRatio": shape, "edits": [] },
        "assets": [],
    })
}

struct Rig {
    app: App,
    dir: TempDir,
    engine: Arc<Editor>,
    /// Engine pages launched so far.
    launches: Arc<AtomicUsize>,
}

struct Answer {
    data: Value,
    text: String,
    error: bool,
    progress: Vec<f64>,
}

impl Answer {
    #[track_caller]
    fn ok(self) -> Value {
        assert!(!self.error, "{}", self.text);
        self.data
    }

    #[track_caller]
    fn code(self) -> String {
        assert!(self.error, "{}", self.text);
        self.data["error"]["code"].as_str().unwrap().to_owned()
    }

    fn notes(&self) -> String {
        self.data["notes"].to_string()
    }
}

impl Rig {
    fn new() -> Self {
        Self::at(tempfile::tempdir().unwrap())
    }

    fn at(dir: TempDir) -> Self {
        let app = testing::app(dir.path());
        let engine = Arc::new(Editor::default());
        let launches = Arc::new(AtomicUsize::new(0));
        let current = Arc::new(Mutex::new(None::<PageId>));
        let (shared, editor, count) = (app.clone(), engine.clone(), launches.clone());
        app.engine.fake(move || {
            let mut current = lock(&current);
            let page = match *current {
                Some(page) if shared.hub.page(page).is_some() => page,
                _ => {
                    count.fetch_add(1, Ordering::SeqCst);
                    // A new page starts empty, whatever the last one held.
                    editor.change(|document| *document = Value::Null);
                    connect(&shared, Role::Engine, &editor)
                }
            };
            *current = Some(page);
            async move { Ok(page) }
        });
        Self { app, dir, engine, launches }
    }

    /// A tab showing a project of its own.
    fn tab(&self, project: &str) -> (PageId, Arc<Editor>) {
        let editor = Arc::new(Editor::default());
        editor.change(|current| *current = document(project, &json!("9:16")));
        let page = connect(&self.app, Role::Tab, &editor);
        self.shows(page, project);
        (page, editor)
    }

    fn shows(&self, page: PageId, project: &str) {
        let project = Some(testing::brief(project));
        self.app.hub.receive(page, FromPage::Event(PageEvent::Project { project }));
    }

    async fn ask(&self, tool: &str, arguments: Value) -> Answer {
        self.ask_as("a", tool, arguments).await
    }

    async fn ask_as(&self, agent: &str, tool: &str, arguments: Value) -> Answer {
        self.ask_within(None, agent, tool, arguments).await
    }

    /// As an agent whose MCP server was started with `--root`.
    async fn ask_within(
        &self,
        root: Option<&Path>,
        agent: &str,
        tool: &str,
        arguments: Value,
    ) -> Answer {
        let client = AgentInfo { id: agent.into(), name: "Test".into() };
        let roots = root.map(|root| vec![root.to_owned()]);
        let request = AgentCall { tool: tool.into(), arguments, client, roots };
        let (out, mut events) = mpsc::unbounded_channel();
        call(self.app.clone(), request, out).await;
        let mut progress = Vec::new();
        while let Some(event) = events.recv().await {
            match event {
                AgentEvent::Progress { value, .. } => progress.push(value),
                AgentEvent::Result { content, structured_content, is_error } => {
                    assert!(events.recv().await.is_none(), "the result comes last, and once");
                    let text = content[0]["text"].as_str().unwrap().to_owned();
                    let data = structured_content.unwrap();
                    return Answer { data, text, error: is_error, progress };
                }
            }
        }
        panic!("no result");
    }

    async fn create(&self, name: &str) -> PathBuf {
        let made = self.ask("create_project", json!({ "name": name })).await.ok();
        PathBuf::from(made["path"].as_str().unwrap())
    }

    async fn edit(&self, text: &str) -> Answer {
        self.ask("edit_timeline", json!({ "text": text })).await
    }
}

fn connect(app: &App, role: Role, editor: &Arc<Editor>) -> PageId {
    let (shared, editor) = (app.clone(), editor.clone());
    let own = Arc::new(Mutex::new(None));
    let known = own.clone();
    let page = testing::page(app, role, move |method, params, progress| {
        let (app, editor, own) = (shared.clone(), editor.clone(), known.clone());
        async move {
            let page = *lock(&own);
            editor.answer(&app, page, &method, params, progress).await
        }
    });
    *lock(&own) = Some(page);
    page
}

fn edits_in(path: &Path) -> Vec<String> {
    Editor::edits(&serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap())
}

/// The same project, as somebody else left it.
fn rewrite(path: &Path, edit: &str) {
    let mut document: Value =
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    document["project"]["edits"].as_array_mut().unwrap().push(json!(edit));
    std::fs::write(path, document.to_string()).unwrap();
}

fn count(dir: &Path) -> usize {
    std::fs::read_dir(dir).map(|entries| entries.count()).unwrap_or(0)
}

async fn soon(mut done: impl FnMut() -> bool) {
    for _ in 0..200 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it did not happen");
}

#[tokio::test]
async fn a_new_project_is_a_file_and_every_edit_reaches_it() {
    let rig = Rig::new();
    let made = rig.ask("create_project", json!({ "name": "My/Trip", "aspect_ratio": "1:1" })).await;
    let made = made.ok();
    assert_eq!(made["project"], "my-trip");
    let path = PathBuf::from(made["path"].as_str().unwrap());
    assert!(path.starts_with(canonical(&rig.app.config.projects_dir).unwrap()));
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains(r#""aspectRatio":"1:1""#), "{text}");

    assert_eq!(rig.edit("one").await.ok()["project"], "my-trip");
    assert_eq!(edits_in(&path), ["one"]);
    // Nobody's work was replaced, so there is nothing to keep a copy of.
    assert_eq!(count(&rig.app.config.state_dir.join("backups")), 0);
    // The same name again is another project.
    let again = rig.create("My/Trip").await;
    assert_ne!(again, path);
    let taken = rig.ask("create_project", json!({ "name": "x", "path": path })).await;
    assert!(taken.text.contains("open_project"), "{}", taken.text);
    assert_eq!(taken.code(), "file_exists");
    // A failed creation does not stand in the way of the next call.
    assert_eq!(rig.edit("two").await.ok()["project"], again_id(&again));
}

fn again_id(path: &Path) -> String {
    path.file_stem().unwrap().to_string_lossy().to_lowercase().replace(' ', "-")
}

#[tokio::test]
async fn only_a_change_touches_the_file() {
    let rig = Rig::new();
    let path = rig.create("a").await;
    let before = std::fs::read_to_string(&path).unwrap();
    rig.ask("get_project", json!({})).await.ok();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), before);
    let failed = rig.ask("edit_timeline", json!({ "text": "half", "do": "fail" })).await;
    assert_eq!(failed.code(), "bad_operation");
    // An error is no promise that nothing happened: half of it had.
    assert_eq!(edits_in(&path), ["half"]);
}

#[tokio::test]
async fn switching_projects_keeps_each_edit_in_its_file() {
    let rig = Rig::new();
    let first = rig.create("first").await;
    rig.edit("one").await.ok();
    let second = rig.create("second").await;
    rig.edit("two").await.ok();
    let back = rig.ask("edit_timeline", json!({ "text": "three", "project": "first" })).await;
    assert!(back.notes().contains("undo history"), "{}", back.notes());
    back.ok();
    // The explicit project is the current one from then on.
    let next = rig.edit("four").await;
    assert_eq!(next.notes(), "null");
    next.ok();
    assert_eq!(edits_in(&first), ["one", "three", "four"]);
    assert_eq!(edits_in(&second), ["two"]);
    // The id in the document works as well as ours.
    let same = rig.ask("get_project", json!({ "project": "id-second" })).await.ok();
    assert_eq!(same["edits"], json!(["two"]));
    // Agents do not share their current project.
    let other = rig.ask_as("b", "get_project", json!({})).await;
    assert_eq!(other.code(), "not_found");
}

#[tokio::test]
async fn a_file_changed_by_someone_else_is_never_replaced() {
    let rig = Rig::new();
    let path = rig.create("shared").await;
    rig.edit("mine").await.ok();
    rewrite(&path, "theirs");
    let conflict = rig.edit("again").await;
    assert!(conflict.text.contains("do not repeat it"), "{}", conflict.text);
    assert_eq!(conflict.data["error"]["details"]["applied"], true);
    assert_eq!(conflict.code(), "project_conflict");
    assert_eq!(edits_in(&path), ["mine", "theirs"]);
    let beside = path.with_file_name("shared (agent version).selfcut");
    assert_eq!(edits_in(&beside), ["mine", "again"]);
    // And the work goes on there.
    rig.edit("more").await.ok();
    assert_eq!(edits_in(&beside), ["mine", "again", "more"]);
    let open = rig.ask("list_projects", json!({})).await.ok();
    assert_eq!(open["open"][0]["path"], json!(beside));
    // The other version opens as a project of its own.
    let theirs = rig.ask("open_project", json!({ "path": path })).await.ok();
    assert_eq!(theirs["project"], "shared-2");
}

#[tokio::test]
async fn a_change_on_disk_is_picked_up_when_no_work_would_be_lost() {
    let rig = Rig::new();
    let path = rig.create("a").await;
    rig.ask("get_project", json!({})).await.ok();
    rewrite(&path, "theirs");
    let seen = rig.ask("get_project", json!({})).await;
    assert!(seen.notes().contains("changed on disk"), "{}", seen.notes());
    assert_eq!(seen.ok()["edits"], json!(["theirs"]));
    rig.edit("mine").await.ok();
    assert_eq!(edits_in(&path), ["theirs", "mine"]);
}

#[tokio::test]
async fn the_original_is_backed_up_once() {
    let rig = Rig::new();
    let path = rig.dir.path().join("film.selfcut");
    let original = document("film", &json!("16:9")).to_string();
    std::fs::write(&path, &original).unwrap();
    let opened = rig.ask("open_project", json!({ "path": path })).await.ok();
    assert_eq!((&opened["project"], &opened["missing_media"]), (&json!("film"), &json!([])));
    let backups = rig.app.config.state_dir.join("backups");
    assert_eq!(count(&backups), 0);
    rig.edit("one").await.ok();
    rig.edit("two").await.ok();
    let kept: Vec<_> = std::fs::read_dir(&backups).unwrap().flatten().collect();
    assert_eq!(kept.len(), 1);
    assert_eq!(std::fs::read_to_string(kept[0].path()).unwrap(), original);
    assert_eq!(edits_in(&path), ["one", "two"]);
}

#[tokio::test]
async fn an_unwritable_file_costs_neither_the_edit_nor_the_other_projects() {
    let rig = Rig::new();
    let folder = rig.dir.path().join("usb");
    std::fs::create_dir(&folder).unwrap();
    let path = folder.join("a.selfcut");
    rig.ask("create_project", json!({ "name": "a", "path": path })).await.ok();
    // The drive is gone, and something else took its place.
    std::fs::remove_dir_all(&folder).unwrap();
    std::fs::write(&folder, "").unwrap();
    assert!(rig.edit("one").await.error);
    // Reading and copying still work, and the copy has the edit.
    let read = rig.ask("get_project", json!({})).await.ok();
    assert_eq!(read["edits"], json!(["one"]));
    let copy = rig.dir.path().join("copy.selfcut");
    rig.ask("save_project_as", json!({ "path": copy })).await.ok();
    assert_eq!(edits_in(&copy), ["one"]);
    rig.create("b").await;
    rig.edit("two").await.ok();
}

#[tokio::test]
async fn an_engine_that_dies_is_replaced_and_the_edit_made_once() {
    let rig = Rig::new();
    let path = rig.create("a").await;
    rig.edit("one").await.ok();
    // Between two calls.
    let engine = rig.app.hub.pages().into_iter().find(|page| page.role == Role::Engine).unwrap();
    rig.app.hub.remove(engine.id);
    let next = rig.edit("two").await;
    assert!(next.notes().contains("undo history"), "{}", next.notes());
    next.ok();
    assert_eq!(edits_in(&path), ["one", "two"]);
    assert_eq!(rig.launches.load(Ordering::SeqCst), 2);
    // During one, each time it is tried.
    let fatal = rig.ask("edit_timeline", json!({ "text": "bad", "do": "crash" })).await;
    assert_eq!(fatal.code(), "engine_gone");
    assert_eq!(rig.launches.load(Ordering::SeqCst), 3);
    assert_eq!(edits_in(&path), ["one", "two"]);
    rig.edit("three").await.ok();
    assert_eq!(edits_in(&path), ["one", "two", "three"]);
}

#[tokio::test]
async fn an_edit_cut_short_by_the_agent_still_reaches_the_file() {
    let rig = Rig::new();
    let path = rig.create("a").await;
    let hang = rig.ask("edit_timeline", json!({ "text": "one", "do": "hang" }));
    assert!(tokio::time::timeout(Duration::from_millis(100), hang).await.is_err());
    soon(|| edits_in(&path) == ["one"]).await;
    // Nothing stays locked behind it.
    rig.edit("two").await.ok();
    assert_eq!(edits_in(&path), ["one", "two"]);
}

#[tokio::test]
async fn without_a_project_the_call_goes_to_the_live_one_or_says_what_to_do() {
    let rig = Rig::new();
    let lost = rig.ask("get_project", json!({})).await;
    assert!(lost.text.contains("create_project"), "{}", lost.text);
    assert_eq!(lost.code(), "not_found");
    let unknown = rig.ask("get_project", json!({ "project": "nope" })).await;
    assert!(unknown.text.contains("list_projects"), "{}", unknown.text);

    let (page, editor) = rig.tab("holiday");
    assert_eq!(rig.edit("one").await.ok()["project"], "live");
    assert_eq!(Editor::edits(&lock(&editor.document)), ["one"]);
    assert_eq!(rig.launches.load(Ordering::SeqCst), 0, "a tab needs no engine");

    // A project on disk takes over, until asked otherwise.
    rig.create("a").await;
    assert_eq!(rig.edit("two").await.ok()["project"], "a");
    assert_eq!(rig.ask("get_project", json!({ "project": "live" })).await.ok()["project"], "live");
    assert_eq!(rig.edit("three").await.ok()["project"], "live");

    // The user opens something else in that tab: not what the agent meant.
    rig.shows(page, "taxes");
    assert_eq!(rig.edit("four").await.code(), "project_gone");
    assert_eq!(Editor::edits(&lock(&editor.document)), ["one", "three"]);
    // A reload is a new page with the same project.
    rig.app.hub.remove(page);
    let (_, reloaded) = rig.tab("holiday");
    rig.edit("five").await.ok();
    assert_eq!(Editor::edits(&lock(&reloaded.document)), ["five"]);
}

#[tokio::test]
async fn several_tabs_are_told_apart_by_their_project() {
    let rig = Rig::new();
    let (_, first) = rig.tab("first");
    let (_, second) = rig.tab("second");
    let live = rig.ask("list_projects", json!({})).await.ok()["live"].take();
    assert_eq!((&live[0]["id"], &live[0]["name"]), (&json!("live"), &json!("second")));
    assert_eq!(live[1]["id"], "first");
    rig.ask("edit_timeline", json!({ "text": "x", "project": "first" })).await.ok();
    rig.ask("edit_timeline", json!({ "text": "y", "project": "live" })).await.ok();
    assert_eq!(Editor::edits(&lock(&first.document)), ["x"]);
    assert_eq!(Editor::edits(&lock(&second.document)), ["y"]);
}

#[tokio::test]
async fn the_user_decides_what_agents_do_with_their_tab() {
    let rig = Rig::new();
    // Not a word that could be part of a path: macOS has /private.
    let (page, editor) = rig.tab("unshown");
    let set = |access| rig.app.hub.receive(page, FromPage::Event(PageEvent::Access { access }));
    set(Access::View);
    rig.ask("get_project", json!({})).await.ok();
    let refused = rig.edit("no").await;
    assert!(refused.text.contains("Companion menu"), "{}", refused.text);
    assert_eq!(refused.code(), "access_view_only");
    // An older tab still says its name, a current one does not even do that.
    set(Access::Off);
    assert_eq!(rig.ask("get_project", json!({})).await.code(), "access_off");
    assert_eq!(rig.ask("get_project", json!({ "project": "live" })).await.code(), "access_off");
    for tool in ["list_projects", "companion_status"] {
        assert!(!rig.ask(tool, json!({})).await.text.contains("unshown"), "{tool}");
    }
    assert!(Editor::edits(&lock(&editor.document)).is_empty());
}

#[tokio::test]
async fn a_tab_closed_during_an_edit_leaves_an_honest_doubt() {
    let rig = Rig::new();
    let (page, _editor) = rig.tab("a");
    let edit = rig.ask("edit_timeline", json!({ "text": "x", "do": "hang" }));
    let close = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        rig.app.hub.remove(page);
    };
    let (answer, ()) = tokio::join!(edit, close);
    assert!(answer.text.contains("may or may not"), "{}", answer.text);
    assert_eq!(answer.code(), "page_gone");
}

#[tokio::test]
async fn a_render_runs_beside_edits_and_holds_its_project() {
    let rig = Rig::new();
    let path = rig.create("film").await;
    rig.create("other").await;
    let started =
        rig.ask("render_project", json!({ "project": "film", "wait_seconds": 0 })).await.ok();
    let job = started["job_id"].as_str().unwrap().to_owned();
    assert_eq!((&started["state"], &started["project"]), (&json!("running"), &json!("film")));
    assert!(started["notes"].to_string().contains(&job));

    // Same project: edits go on, a second render does not.
    rig.edit("meanwhile").await.ok();
    assert_eq!(edits_in(&path), ["meanwhile"]);
    let second = rig.ask("render_project", json!({})).await;
    assert!(second.text.contains(&job), "{}", second.text);
    assert_eq!(second.code(), "render_running");
    // Another one would have to take its place in the engine.
    let other = rig.ask("get_project", json!({ "project": "other" })).await;
    assert_eq!(other.code(), "render_running");
    assert_eq!(
        rig.ask("close_project", json!({ "project": "film" })).await.code(),
        "render_running"
    );
    assert!(rig.app.activity.is_busy());

    let follow = json!({ "job_id": job, "wait_seconds": 20 });
    let release = async {
        tokio::time::sleep(Duration::from_millis(50)).await;
        rig.engine.finish.notify_one();
    };
    let (done, ()) = tokio::join!(rig.ask("get_job", follow), release);
    assert!(done.progress.contains(&0.5), "{:?}", done.progress);
    let done = done.ok();
    assert_eq!((&done["state"], &done["progress"]), (&json!("done"), &json!(1.0)));
    let file = PathBuf::from(done["path"].as_str().unwrap());
    assert_eq!(file.file_name().unwrap(), "film youtube-1080.mp4");
    assert_eq!(done["size"], file.metadata().unwrap().len());
    let params: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(params["presetId"], "youtube-1080");
    assert_eq!(params["range"], Value::Null);
    assert!(!rig.app.activity.is_busy());
    rig.ask("get_project", json!({ "project": "other" })).await.ok();
}

#[tokio::test]
async fn a_render_never_replaces_a_file_unasked() {
    let rig = Rig::new();
    rig.create("film").await;
    let path = rig.dir.path().join("out.mp4");
    std::fs::write(&path, "precious").unwrap();
    let taken = rig.ask("render_project", json!({ "path": path })).await;
    assert_eq!(taken.code(), "file_exists");
    let wrong = rig.ask("render_project", json!({ "path": path, "preset": "mp3-192" })).await;
    assert!(wrong.text.contains(".mp3"), "{}", wrong.text);
    assert_eq!(wrong.code(), "invalid_arguments");
    let outside = rig.dir.path().parent().unwrap();
    let outside = rig.ask("render_project", json!({ "path": outside.join("x.mp4") })).await;
    assert_eq!(outside.code(), "path_not_allowed");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "precious");
    rig.engine.finish.notify_one();
    let range = json!({ "start_ms": 100, "end_ms": 200 });
    let done = json!({ "path": path, "overwrite": true, "range": range, "normalize": false });
    rig.ask("render_project", done).await.ok();
    let params: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(params["range"], json!({ "startMs": 100.0, "endMs": 200.0 }));
    assert_eq!(params["normalize"], false);
}

#[tokio::test]
async fn cancelling_a_render_stops_it_and_frees_the_project() {
    let rig = Rig::new();
    rig.create("film").await;
    let started = rig.ask("render_project", json!({ "wait_seconds": 0 })).await.ok();
    let cancelled = rig.ask("cancel_job", json!({ "job_id": started["job_id"] })).await.ok();
    assert_eq!(cancelled["state"], "cancelled");
    assert_eq!(count(&rig.app.config.renders_dir), 0);
    rig.create("next").await;
    assert_eq!(rig.ask("cancel_job", json!({ "job_id": "render-x" })).await.code(), "not_found");
    let jobs = rig.ask("list_jobs", json!({})).await.ok();
    assert_eq!(jobs["jobs"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn hanging_up_stops_a_render_nobody_heard_of_and_no_other() {
    let rig = Rig::new();
    rig.create("film").await;
    let patience = Duration::from_millis(100);
    let render = rig.ask("render_project", json!({ "wait_seconds": 30 }));
    assert!(tokio::time::timeout(patience, render).await.is_err());
    soon(|| !rig.app.activity.is_busy()).await;
    let jobs = rig.ask("list_jobs", json!({})).await.ok();
    assert_eq!(jobs["jobs"][0]["state"], "cancelled");

    let started = rig.ask("render_project", json!({ "wait_seconds": 0 })).await.ok();
    let follow = rig.ask("get_job", json!({ "job_id": started["job_id"], "wait_seconds": 30 }));
    assert!(tokio::time::timeout(patience, follow).await.is_err());
    let still = rig.ask("get_job", json!({ "job_id": started["job_id"] })).await.ok();
    assert_eq!(still["state"], "running");
}

#[tokio::test]
async fn a_render_whose_page_dies_fails_with_a_reason() {
    let rig = Rig::new();
    rig.create("film").await;
    let started = rig.ask("render_project", json!({ "wait_seconds": 0 })).await.ok();
    let engine = rig.app.hub.pages()[0].id;
    rig.app.hub.remove(engine);
    let failed =
        rig.ask("get_job", json!({ "job_id": started["job_id"], "wait_seconds": 20 })).await;
    assert!(failed.text.contains("stopped during the render"), "{}", failed.text);
    assert_eq!(failed.code(), "engine_gone");
    rig.edit("goes on").await.ok();

    let (page, _editor) = rig.tab("live one");
    let started = json!({ "wait_seconds": 0, "project": "live" });
    let started = rig.ask("render_project", started).await.ok();
    // The shape of the live project decided the preset.
    assert!(started["path"].as_str().unwrap().ends_with("live one tiktok-1080.mp4"), "{started}");
    rig.app.hub.remove(page);
    let failed =
        rig.ask("get_job", json!({ "job_id": started["job_id"], "wait_seconds": 20 })).await;
    assert_eq!(failed.code(), "page_gone");
}

#[tokio::test]
async fn sources_are_imported_together_found_again_and_relinked() {
    let rig = Rig::new();
    let rushes = rig.dir.path().join("rushes");
    std::fs::create_dir_all(rushes.join("day 2/.cache")).unwrap();
    for name in ["a.mp4", "notes.txt", "day 2/b.wav", "day 2/.cache/c.mp4"] {
        std::fs::write(rushes.join(name), name).unwrap();
    }
    let names = |listed: Value| -> Vec<String> {
        let files = listed["files"].as_array().unwrap().iter();
        let name = |file: &Value| {
            Path::new(file["path"].as_str().unwrap())
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
        };
        files.filter_map(name).collect()
    };
    let flat = rig.ask("list_media", json!({ "directory": rushes })).await.ok();
    assert_eq!(flat["files"][0]["kind"], "video");
    assert!(flat["folders"][0].as_str().unwrap().ends_with("day 2"));
    assert_eq!(names(flat), ["a.mp4"]);
    let deep = rig.ask("list_media", json!({ "directory": rushes, "recursive": true })).await.ok();
    assert_eq!(names(deep), ["a.mp4", "b.wav"]);
    let outside = rig.dir.path().parent().unwrap();
    let outside = rig.ask("list_media", json!({ "directory": outside })).await;
    assert_eq!(outside.code(), "path_not_allowed");

    let path = rig.create("film").await;
    let (a, missing) = (rushes.join("a.mp4"), rushes.join("zz.mp4"));
    let half = rig.ask("import_media", json!({ "paths": [a, missing, rushes] })).await;
    assert!(half.text.contains("zz.mp4") && half.text.contains("list_media"), "{}", half.text);
    assert_eq!(half.code(), "cannot_import");
    let done = rig.ask("import_media", json!({ "paths": [a], "place": "append" })).await.ok();
    assert_eq!(done["imported"], 1);
    assert!(std::fs::read_to_string(&path).unwrap().contains("a.mp4"));

    // Opening it again finds the file, until it is gone for good.
    rig.ask("close_project", json!({})).await.ok();
    let opened = rig.ask("open_project", json!({ "path": path })).await.ok();
    assert_eq!(opened["missing_media"], json!([]));
    rig.ask("close_project", json!({})).await.ok();
    std::fs::remove_file(&a).unwrap();
    let opened = rig.ask("open_project", json!({ "path": path })).await;
    assert!(opened.notes().contains("relink_media"), "{}", opened.notes());
    assert_eq!(opened.ok()["missing_media"], json!([{ "asset_id": "asset-0", "name": "a.mp4" }]));
    let moved = rushes.join("day 2/renamed.mp4");
    std::fs::write(&moved, "a.mp4").unwrap();
    rig.ask("relink_media", json!({ "asset_id": "asset-0", "path": moved })).await.ok();
    let opened = rig.ask("open_project", json!({ "path": path })).await.ok();
    assert_eq!(opened["missing_media"], json!([]));
}

#[tokio::test]
async fn a_copy_leaves_the_project_where_it_was() {
    let rig = Rig::new();
    let (_, editor) = rig.tab("holiday");
    let copy = rig.dir.path().join("copy.selfcut");
    let saved = rig.ask("save_project_as", json!({ "path": copy })).await.ok();
    assert_eq!(saved["project"], "live");
    rig.edit("one").await.ok();
    assert_eq!(Editor::edits(&lock(&editor.document)), ["one"]);
    assert!(edits_in(&copy).is_empty());
    let again = rig.ask("save_project_as", json!({ "path": copy })).await;
    assert_eq!(again.code(), "file_exists");
    rig.ask("save_project_as", json!({ "path": copy, "overwrite": true })).await.ok();
    assert_eq!(edits_in(&copy), ["one"]);

    // The copy is a second document with the id the tab shows.
    let opened = rig.ask("open_project", json!({ "path": copy })).await;
    opened.ok();
    rig.edit("two").await.ok();
    let mine = rig.ask("edit_timeline", json!({ "text": "three", "project": "id-holiday" })).await;
    assert_eq!(mine.ok()["project"], "copy");
    assert_eq!(edits_in(&copy), ["one", "two", "three"]);
    let own = rig.ask("save_project_as", json!({ "path": copy, "overwrite": true })).await;
    assert_eq!(own.code(), "project_open");
    let wrong = rig.ask("save_project_as", json!({ "path": "~/copy.json" })).await;
    assert_eq!(wrong.code(), "invalid_arguments");
}

#[tokio::test]
async fn an_agent_finds_its_project_again_after_a_restart() {
    let rig = Rig::new();
    let path = rig.create("film").await;
    rig.edit("one").await.ok();
    let Rig { app, dir, .. } = rig;
    drop(app);
    let rig = Rig::at(dir);
    // Were it forgotten, this would go to whatever the user has open.
    let (_, tab) = rig.tab("private");
    assert_eq!(rig.edit("two").await.ok()["project"], "film");
    assert_eq!(edits_in(&path), ["one", "two"]);
    assert!(Editor::edits(&lock(&tab.document)).is_empty());
}

#[tokio::test]
async fn agents_are_listed_while_they_work_and_a_little_after() {
    let rig = Rig::new();
    rig.ask("list_jobs", json!({})).await.ok();
    rig.ask_as("b", "list_jobs", json!({})).await.ok();
    assert_eq!(rig.app.hub.agents().len(), 2);
    soon(|| rig.app.hub.agents().is_empty()).await;
    rig.ask("list_jobs", json!({})).await.ok();
    assert_eq!(rig.app.hub.agents()[0].id, "a");
    soon(|| rig.app.hub.agents().is_empty()).await;
}

#[tokio::test]
async fn two_agents_editing_two_projects_do_not_mix_them_up() {
    let rig = Rig::new();
    let first = rig.create("first").await;
    let made = rig.ask_as("b", "create_project", json!({ "name": "second" })).await.ok();
    let second = PathBuf::from(made["path"].as_str().unwrap());
    let work = async |agent: &str| {
        for n in 0..5 {
            rig.ask_as(agent, "edit_timeline", json!({ "text": format!("{agent}{n}") })).await.ok();
        }
    };
    tokio::join!(work("a"), work("b"));
    assert_eq!(edits_in(&first), ["a0", "a1", "a2", "a3", "a4"]);
    assert_eq!(edits_in(&second), ["b0", "b1", "b2", "b3", "b4"]);
}

#[tokio::test]
async fn bad_calls_and_images() {
    let rig = Rig::new();
    let unknown = rig.ask("explode", json!({})).await;
    assert!(unknown.text.contains("render_project"), "{}", unknown.text);
    assert_eq!(unknown.code(), "unknown_tool");
    let typed = rig.ask("get_project", json!({ "project": 3 })).await;
    assert_eq!(typed.code(), "invalid_arguments");
    let both = json!({ "preset": "youtube-1080", "resolution": "4k" });
    assert_eq!(rig.tab("a").1.loads.load(Ordering::SeqCst), 0);
    assert_eq!(rig.ask("render_project", both).await.code(), "invalid_arguments");
    assert_eq!(rig.ask("close_project", json!({})).await.code(), "not_yours_to_close");
    // Only a Companion without ffmpeg can be told so.
    let folder = tempfile::tempdir().unwrap();
    let mut config = crate::config::Config::isolated(folder.path());
    config.ffmpeg = Some(folder.path().join("no-ffmpeg"));
    let bare = Rig { app: App::new(config), dir: folder, ..Rig::new() };
    bare.tab("a");
    let native = bare.ask("render_project", json!({ "native_format": "prores422hq" })).await;
    assert!(native.text.contains("youtube-1080"), "{}", native.text);
    assert_eq!(native.code(), "format_unavailable");

    let client = AgentInfo { id: "a".into(), name: "Test".into() };
    let request =
        AgentCall { tool: "preview_frames".into(), arguments: Value::Null, client, roots: None };
    let (out, mut events) = mpsc::unbounded_channel();
    call(rig.app.clone(), request, out).await;
    let AgentEvent::Result { content, .. } = events.recv().await.unwrap() else { panic!() };
    assert_eq!(content[1], json!({ "type": "text", "text": "0 ms" }));
    assert_eq!(content[2], json!({ "type": "image", "data": "AAAA", "mimeType": "image/jpeg" }));
}

#[tokio::test]
async fn footage_is_never_replaced_whatever_was_passed() {
    let rig = Rig::new();
    let dir = rig.dir.path().to_owned();
    let at = |name: &str| dir.join(name);
    std::fs::write(at("a.mp4"), "footage").unwrap();
    std::fs::hard_link(at("a.mp4"), at("other name.mp4")).unwrap();
    std::fs::hard_link(at("a.mp4"), at("a.selfcut")).unwrap();
    rig.create("film").await;
    rig.ask("import_media", json!({ "paths": [at("a.mp4")] })).await.ok();
    let refused = async |rig: &Rig, tool: &str, name: &str| {
        let arguments = match tool {
            "create_project" => json!({ "name": "x", "path": at(name) }),
            _ => json!({ "path": at(name), "overwrite": true }),
        };
        let answer = rig.ask(tool, arguments).await;
        assert!(answer.text.contains("another path"), "{}", answer.text);
        assert_eq!(answer.code(), "is_a_source", "{tool} {name}");
        assert_eq!(std::fs::read_to_string(at("a.mp4")).unwrap(), "footage");
        assert!(rig.ask("list_jobs", json!({})).await.ok()["jobs"][0].is_null());
    };
    refused(&rig, "render_project", "a.mp4").await;
    refused(&rig, "render_project", "other name.mp4").await;
    refused(&rig, "save_project_as", "a.selfcut").await;
    refused(&rig, "create_project", "a.selfcut").await;
    // Not told to pass `overwrite` either, which would only lead to the above.
    let plain = rig.ask("render_project", json!({ "path": at("a.mp4") })).await;
    assert_eq!(plain.code(), "is_a_source");

    // Remembered by the next run, with no project open that uses it.
    rig.ask("close_project", json!({})).await.ok();
    let rig = Rig { app: testing::app(&dir), ..rig };
    let (_, tab) = rig.tab("holiday");
    let render = async |name: &str| {
        let arguments = json!({ "path": at(name), "overwrite": true, "wait_seconds": 0 });
        rig.ask("render_project", arguments).await
    };
    assert_eq!(render("a.mp4").await.code(), "is_a_source");

    // A file dropped on the user's tab, of which nobody told us the path.
    std::fs::write(at("Dropped.mp4"), "rushes").unwrap();
    let source = json!({ "name": "dropped.mp4", "size": 6, "lastModified": 1 });
    tab.change(|document| document["assets"] = json!([{ "id": "d", "source": source }]));
    assert_eq!(render("Dropped.mp4").await.code(), "is_a_source");
}

#[tokio::test]
async fn a_file_about_to_be_replaced_is_not_taken_as_footage() {
    let rig = Rig::new();
    let path = rig.dir.path().join("out.mp4");
    std::fs::write(&path, "last week's render").unwrap();
    rig.create("film").await;
    let render = json!({ "path": path, "overwrite": true, "wait_seconds": 0 });
    let job = rig.ask("render_project", render).await.ok();
    let import = json!({ "paths": [path] });
    let early = rig.ask("import_media", import.clone()).await;
    assert!(early.text.contains("render"), "{}", early.text);
    assert_eq!(early.code(), "cannot_import");
    rig.ask("cancel_job", json!({ "job_id": job["job_id"] })).await.ok();
    rig.ask("import_media", import).await.ok();
}

#[tokio::test]
async fn an_agent_with_its_own_folders_reaches_nothing_else() {
    let rig = Rig::new();
    let dir = canonical(rig.dir.path()).unwrap();
    let (inside, outside) = (dir.join("in"), dir.join("out"));
    for folder in [&inside, &outside] {
        std::fs::create_dir(folder).unwrap();
    }
    let footage = outside.join("a.mp4");
    std::fs::write(&footage, "footage").unwrap();
    let film = rig.create("film").await;
    rig.ask("import_media", json!({ "paths": [footage] })).await.ok();
    let shared = inside.join("shared.selfcut");
    rig.ask("save_project_as", json!({ "path": shared })).await.ok();

    let ask = async |tool: &str, arguments: Value| {
        rig.ask_within(Some(&inside), "b", tool, arguments).await
    };
    let status = ask("companion_status", json!({})).await.ok();
    assert_eq!(status["allowed_folders"], json!([inside]));
    assert_eq!(status["folders"]["projects"], json!(inside.join("SelfCut").join("Projects")));
    assert_eq!(status["open_projects"], json!([]));
    let unknown = ask("get_project", json!({ "project": "film" })).await;
    assert!(unknown.text.contains("Open from disk: none"), "{}", unknown.text);
    assert_eq!(unknown.code(), "not_found");
    assert_eq!(ask("get_project", json!({ "project": "id-film" })).await.code(), "not_found");
    for (tool, arguments) in [
        ("open_project", json!({ "path": film })),
        ("list_media", json!({ "directory": outside })),
        ("create_project", json!({ "name": "x", "path": outside.join("x.selfcut") })),
    ] {
        assert_eq!(ask(tool, arguments).await.code(), "path_not_allowed", "{tool}");
    }

    // The footage of a project it may open is not found where it may not look,
    // and what someone else had loaded is not shown to it either.
    let opened = rig.ask("open_project", json!({ "path": shared })).await.ok();
    assert_eq!(opened["missing_media"], json!([]));
    let loads = rig.engine.loads.load(Ordering::SeqCst);
    let opened = ask("open_project", json!({ "path": shared })).await.ok();
    assert_eq!(opened["missing_media"][0]["name"], "a.mp4");
    assert_eq!(rig.engine.loads.load(Ordering::SeqCst), loads + 1);
    let relink = ask("relink_media", json!({ "asset_id": "asset-0", "path": footage })).await;
    assert_eq!(relink.code(), "path_not_allowed");
    let import = ask("import_media", json!({ "paths": [footage] })).await;
    assert_eq!(import.code(), "cannot_import");
    let render = ask("render_project", json!({ "path": outside.join("b.mp4") })).await;
    assert_eq!(render.code(), "path_not_allowed");
    let made = ask("create_project", json!({ "name": "mine" })).await.ok();
    assert!(Path::new(made["path"].as_str().unwrap()).starts_with(&inside));

    // Nor does it learn of a render that goes elsewhere, or get to stop it.
    let arguments = json!({ "project": "film", "wait_seconds": 0 });
    let job = rig.ask("render_project", arguments).await.ok()["job_id"].take();
    assert_eq!(ask("list_jobs", json!({})).await.ok()["jobs"], json!([]));
    assert_eq!(ask("cancel_job", json!({ "job_id": job })).await.code(), "not_found");
    let busy = ask("get_project", json!({ "project": "mine" })).await;
    assert!(!busy.text.contains(job.as_str().unwrap()), "{}", busy.text);
    assert_eq!(busy.code(), "render_running");
}

#[tokio::test]
async fn folders_of_an_agent_may_lie_outside_those_of_the_companion() {
    let rig = Rig::new();
    let drive = tempfile::tempdir().unwrap();
    let drive = canonical(drive.path()).unwrap();
    std::fs::write(drive.join("a.mp4"), "footage").unwrap();
    let ask = async |tool: &str, arguments: Value| {
        rig.ask_within(Some(&drive), "b", tool, arguments).await
    };
    let made = ask("create_project", json!({ "name": "film" })).await.ok();
    let path = PathBuf::from(made["path"].as_str().unwrap());
    assert!(path.starts_with(&drive));
    ask("import_media", json!({ "paths": [drive.join("a.mp4")] })).await.ok();
    ask("edit_timeline", json!({ "text": "one" })).await.ok();
    // Someone else's project takes the engine, and the way back works.
    rig.create("other").await;
    ask("edit_timeline", json!({ "text": "two" })).await.ok();
    assert_eq!(edits_in(&path), ["one", "two"]);
    assert_eq!(rig.ask("get_project", json!({ "project": "film" })).await.code(), "not_found");

    let gone = drive.join("gone");
    let nowhere = rig.ask_within(Some(&gone), "c", "companion_status", json!({})).await;
    assert!(nowhere.text.contains("--root"), "{}", nowhere.text);
    assert_eq!(nowhere.code(), "path_not_allowed");
}

#[tokio::test]
async fn a_huge_file_is_no_project_and_is_not_read() {
    let rig = Rig::new();
    let path = rig.dir.path().join("big.selfcut");
    std::fs::File::create(&path).unwrap().set_len(200 << 20).unwrap();
    let refused = rig.ask("open_project", json!({ "path": path })).await;
    assert!(refused.text.contains("200 MB"), "{}", refused.text);
    assert_eq!(refused.code(), "project_too_large");
    // One that takes the place of a project is someone else's file.
    let path = rig.create("film").await;
    rig.edit("one").await.ok();
    std::fs::File::create(&path).unwrap().set_len(200 << 20).unwrap();
    assert_eq!(rig.edit("two").await.code(), "project_conflict");
    assert_eq!(path.metadata().unwrap().len(), 200 << 20);
    assert_eq!(edits_in(&path.with_file_name("film (agent version).selfcut")), ["one", "two"]);
}

#[tokio::test]
async fn thousands_of_lost_sources_neither_take_long_nor_hold_the_others_up() {
    let rig = Rig::new();
    let folder = rig.dir.path().join("many");
    for n in 0..300 {
        std::fs::create_dir_all(folder.join(format!("day {n}"))).unwrap();
    }
    std::fs::write(folder.join("day 299/4999.mp4"), "here").unwrap();
    let mut project = document("many", &json!("16:9"));
    let asset = |n: usize| {
        let source = json!({ "name": format!("{n}.mp4"), "size": 4, "lastModified": 1 });
        json!({ "id": n.to_string(), "source": source })
    };
    project["assets"] = (0..5_000).map(asset).collect();
    let path = folder.join("many.selfcut");
    std::fs::write(&path, project.to_string()).unwrap();
    // This runtime has one thread: what blocks it stops the clock too.
    let slowest = Arc::new(Mutex::new(Duration::ZERO));
    let clock = tokio::spawn({
        let slowest = slowest.clone();
        async move {
            loop {
                let before = std::time::Instant::now();
                tokio::time::sleep(Duration::from_millis(5)).await;
                let mut slowest = lock(&slowest);
                *slowest = before.elapsed().max(*slowest);
            }
        }
    });
    let start = std::time::Instant::now();
    let opened = rig.ask("open_project", json!({ "path": path })).await.ok();
    clock.abort();
    assert_eq!(opened["missing_media"].as_array().unwrap().len(), 4_999);
    assert!(start.elapsed() < Duration::from_secs(10), "{:?}", start.elapsed());
    assert!(*lock(&slowest) < Duration::from_secs(1), "{:?}", lock(&slowest));
}

#[tokio::test]
async fn a_project_of_a_newer_editor_is_not_saved_without_its_novelties() {
    let rig = Rig::new();
    let path = rig.dir.path().join("new.selfcut");
    let mut project = document("new", &json!("16:9"));
    project["review"] = json!({ "by": "someone" });
    let source = json!({ "name": "a.mp4", "size": 1, "lastModified": 1 });
    project["assets"] = json!([{ "id": "a", "proxy": "b.mp4", "source": source }]);
    std::fs::write(&path, project.to_string()).unwrap();
    lock(&rig.engine.unknown).extend(["review", "proxy"]);
    rig.ask("open_project", json!({ "path": path })).await.ok();
    rig.ask("get_project", json!({})).await.ok();
    for _ in 0..2 {
        let refused = rig.edit("one").await;
        assert!(refused.text.contains("assets.proxy, review"), "{}", refused.text);
        assert_eq!(refused.code(), "project_newer");
    }
    // Neither by the refusal nor by moving on to another project.
    rig.create("other").await;
    assert_eq!(std::fs::read_to_string(&path).unwrap(), project.to_string());
    // The way out it was told of.
    let copy = rig.dir.path().join("copy.selfcut");
    let arguments = json!({ "path": copy, "project": "new" });
    rig.ask("save_project_as", arguments).await.ok();
    rig.ask("open_project", json!({ "path": copy })).await.ok();
    rig.edit("one").await.ok();
    assert_eq!(edits_in(&copy), ["one"]);
}
