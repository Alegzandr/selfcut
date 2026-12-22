//! Which agents are around, and which project each one is working on.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::time::Instant;

use super::jobs::Jobs;
use super::projects::Projects;
use super::scope::Scope;
use crate::app::App;
use crate::error::{ApiError, Result};
use crate::hub::{Access, AgentInfo, PageId, PageInfo, Role};
use crate::util::lock;

/// How long an agent that says nothing still counts as there. Long enough for a
/// model that thinks between two calls, short enough not to hold back an update.
const ABSENT_AFTER: Duration =
    if cfg!(test) { Duration::from_millis(200) } else { Duration::from_secs(5 * 60) };

#[derive(Clone, Default)]
pub struct State {
    pub(super) projects: Projects,
    pub(super) jobs: Jobs,
    inner: Arc<Mutex<Inner>>,
}

#[derive(Default)]
struct Inner {
    agents: Vec<Presence>,
    /// Tab each agent used last, when that was a tab.
    live: HashMap<String, Live>,
    sweeping: bool,
}

struct Presence {
    info: AgentInfo,
    calls: usize,
    seen: Instant,
}

/// A project in a tab, and not the tab: the user can open another one there.
#[derive(Debug, Clone, PartialEq)]
pub struct Live {
    pub page: PageId,
    project: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Target {
    Live(Live),
    Disk(String),
}

impl Target {
    /// What the agent passes as `project` to mean this one.
    pub fn id(&self) -> &str {
        match self {
            Target::Live(_) => "live",
            Target::Disk(id) => id,
        }
    }
}

impl State {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        lock(&self.inner)
    }

    /// Show an agent as present, at least for as long as the guard lives.
    pub fn enter(&self, app: &App, info: &AgentInfo) -> Present {
        let mut inner = self.inner();
        match inner.agents.iter_mut().find(|agent| agent.info.id == info.id) {
            Some(agent) => {
                agent.calls += 1;
                agent.info = info.clone();
            }
            None => {
                inner.agents.push(Presence { info: info.clone(), calls: 1, seen: Instant::now() })
            }
        }
        let sweep = !std::mem::replace(&mut inner.sweeping, true);
        publish(app, &inner);
        drop(inner);
        if sweep {
            tokio::spawn(sweeper(app.clone()));
        }
        Present { state: self.clone(), id: info.id.clone() }
    }

    /// The project a call is about, which becomes the agent's current one.
    pub fn resolve(
        &self,
        app: &App,
        scope: &Scope,
        agent: &str,
        project: Option<&str>,
    ) -> Result<Target> {
        let target = match project {
            None | Some("") => self.current(app, scope, agent)?,
            Some("live") => Target::Live(front_tab(app).ok_or_else(no_tab)?),
            Some(id) => {
                // A file opened in a tab and from disk holds the same id twice.
                // The agent means the one it is working on.
                let mine = self.projects.current(app, agent);
                let mine = mine
                    .filter(|current| self.projects.answers_to(current, id))
                    .filter(|current| self.projects.find(app, scope, current).is_some());
                let tab = tabs(app).into_iter().find(|tab| holds(tab, id));
                match (mine, tab) {
                    (Some(mine), _) => Target::Disk(mine),
                    (None, Some(tab)) => Target::Live(live(&tab)),
                    (None, None) => {
                        let found = self.projects.find(app, scope, id);
                        Target::Disk(found.ok_or_else(|| unknown(app, scope, id))?)
                    }
                }
            }
        };
        self.set_current(app, agent, &target);
        Ok(target)
    }

    pub fn set_current(&self, app: &App, agent: &str, target: &Target) {
        match target {
            Target::Live(live) => {
                self.inner().live.insert(agent.to_owned(), live.clone());
                self.projects.set_current(app, agent, None);
            }
            Target::Disk(id) => {
                self.inner().live.remove(agent);
                self.projects.set_current(app, agent, Some(id));
            }
        }
    }

    /// After a close: the next call has to say what it is about.
    pub fn forget_current(&self, app: &App, agent: &str) {
        self.inner().live.remove(agent);
        self.projects.set_current(app, agent, None);
    }

    pub fn is_current(&self, app: &App, agent: &str, target: &Target) -> bool {
        match target {
            Target::Live(live) => self.inner().live.get(agent) == Some(live),
            Target::Disk(id) => self.projects.current(app, agent).as_ref() == Some(id),
        }
    }

    fn current(&self, app: &App, scope: &Scope, agent: &str) -> Result<Target> {
        if let Some(id) = self.projects.current(app, agent) {
            return match self.projects.find(app, scope, &id) {
                Some(id) => Ok(Target::Disk(id)),
                None => Err(unknown(app, scope, &id)),
            };
        }
        let last = self.inner().live.get(agent).cloned();
        let Some(last) = last else {
            return front_tab(app).map(Target::Live).ok_or_else(no_project);
        };
        // Follow the project, not the tab: a reload is the same project in a new
        // page, and another project in the same page is not what was meant.
        let tabs = tabs(app);
        let same = match &last.project {
            // A tab that shut agents out says nothing of its project, and the
            // agent should learn just that.
            Some(id) => tabs
                .iter()
                .find(|tab| holds(tab, id))
                .or(tabs.iter().find(|tab| tab.id == last.page && tab.access == Access::Off)),
            None => tabs.iter().find(|tab| tab.id == last.page),
        };
        match same {
            Some(tab) => Ok(Target::Live(live(tab))),
            None => Err(ApiError::new(
                "project_gone",
                "The project you were working on is no longer open in the user's browser. Call \
                 list_projects, then pass `project` to say which one to use.",
            )
            .status(409)),
        }
    }
}

/// Tabs an agent may at least look at come first, then the latest used.
pub fn tabs(app: &App) -> Vec<PageInfo> {
    let mut tabs = app.hub.pages();
    tabs.retain(|page| page.role == Role::Tab);
    tabs.sort_by_key(|tab| tab.access == Access::Off);
    tabs
}

/// Whether the user has this very project open too.
pub fn in_a_tab(app: &App, project: &str) -> bool {
    tabs(app).iter().any(|tab| holds(tab, project))
}

fn front_tab(app: &App) -> Option<Live> {
    tabs(app).first().map(live)
}

pub fn live(tab: &PageInfo) -> Live {
    Live { page: tab.id, project: tab.project.as_ref().map(|project| project.id.clone()) }
}

fn holds(tab: &PageInfo, project: &str) -> bool {
    tab.access != Access::Off && tab.project.as_ref().is_some_and(|open| open.id == project)
}

fn no_tab() -> ApiError {
    ApiError::not_found(
        "SelfCut is not open and connected in the user's browser. Ask them to open it and connect \
         it to the Companion, or work on a file with create_project or open_project.",
    )
}

fn no_project() -> ApiError {
    ApiError::not_found(
        "No project is open. Call create_project for a new one, open_project for a .selfcut file, \
         or ask the user to open SelfCut in their browser and connect it to the Companion.",
    )
}

fn unknown(app: &App, scope: &Scope, id: &str) -> ApiError {
    let open = app.agent.projects.list(scope);
    let open: Vec<_> = open.into_iter().map(|open| format!("\"{}\"", open.id)).collect();
    let open = if open.is_empty() { "none".to_owned() } else { open.join(", ") };
    ApiError::not_found(format!(
        "No open project has the id \"{id}\". Open from disk: {open}. Call list_projects for all \
         of them, or open_project with the path of a .selfcut file."
    ))
}

fn publish(app: &App, inner: &Inner) {
    app.hub.set_agents(inner.agents.iter().map(|agent| agent.info.clone()).collect());
}

/// Marks an agent as busy with a call.
pub struct Present {
    state: State,
    id: String,
}

impl Drop for Present {
    fn drop(&mut self) {
        let mut inner = self.state.inner();
        if let Some(agent) = inner.agents.iter_mut().find(|agent| agent.info.id == self.id) {
            agent.calls -= 1;
            agent.seen = Instant::now();
        }
    }
}

/// Takes silent agents off the list, and ends with the last of them.
async fn sweeper(app: App) {
    loop {
        let next = {
            let mut inner = app.agent.inner();
            let now = Instant::now();
            inner.agents.retain(|agent| agent.calls > 0 || now - agent.seen < ABSENT_AFTER);
            publish(&app, &inner);
            if inner.agents.is_empty() {
                inner.sweeping = false;
                return;
            }
            let quiet = inner.agents.iter().filter(|agent| agent.calls == 0);
            quiet.map(|agent| agent.seen + ABSENT_AFTER).min().unwrap_or(now + ABSENT_AFTER)
        };
        tokio::time::sleep_until(next).await;
    }
}
