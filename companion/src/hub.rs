//! The pages connected over WebSocket, and the requests in flight to them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot, watch};

use crate::error::{ApiError, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PageId(pub u64);

/// Identifies a page token without being one: safe to keep, compare and log.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CredentialId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Tab,
    Engine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Edit,
    View,
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectBrief {
    pub id: String,
    pub name: String,
    pub duration_ms: f64,
    pub clips: u64,
    pub revision: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentInfo {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInfo {
    pub id: PageId,
    pub role: Role,
    pub access: Access,
    pub app_version: String,
    pub project: Option<ProjectBrief>,
}

/// What a page says about itself when it connects.
#[derive(Debug, Clone)]
pub struct PageHello {
    pub role: Role,
    pub access: Access,
    pub app_version: String,
    pub project: Option<ProjectBrief>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandImage {
    pub mime_type: String,
    /// Base64, no `data:` prefix.
    pub data: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CommandResult {
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub images: Vec<CommandImage>,
    #[serde(default)]
    pub mutated: bool,
}

/// `value` runs from 0 to 1.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Progress {
    pub value: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// What a page sends. `PageToCompanion` in `src/companion/protocol.ts`.
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum FromPage {
    #[serde(rename_all = "camelCase")]
    Hello {
        role: Role,
        protocol: u32,
        app_version: String,
        access: Access,
        project: Option<ProjectBrief>,
    },
    Progress {
        id: u64,
        #[serde(flatten)]
        progress: Progress,
    },
    Response {
        id: u64,
        result: Option<CommandResult>,
        error: Option<ApiError>,
    },
    Event(PageEvent),
}

#[derive(Debug, Deserialize)]
#[serde(tag = "name", rename_all = "lowercase")]
pub enum PageEvent {
    Project { project: Option<ProjectBrief> },
    Access { access: Access },
}

/// What a page is sent. `CompanionToPage` on the other side.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum ToPage {
    Request { id: u64, method: String, params: Value },
    Cancel { id: u64 },
    Agents { agents: Vec<AgentInfo> },
}

struct Pending {
    done: oneshot::Sender<Result<CommandResult>>,
    progress: Option<mpsc::UnboundedSender<Progress>>,
}

struct Page {
    info: PageInfo,
    /// Which credential opened the session, so revoking it closes the page.
    credential: CredentialId,
    /// Rank of the last sign of life of its project; larger is more recent.
    active: u64,
    out: mpsc::UnboundedSender<ToPage>,
    pending: HashMap<u64, Pending>,
}

#[derive(Default)]
struct State {
    clock: u64,
    pages: HashMap<PageId, Page>,
    agents: Vec<AgentInfo>,
}

impl State {
    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }
}

#[derive(Clone)]
pub struct Hub(Arc<Inner>);

struct Inner {
    state: Mutex<State>,
    changed: watch::Sender<()>,
}

impl Default for Hub {
    fn default() -> Self {
        Self(Arc::new(Inner { state: Mutex::default(), changed: watch::channel(()).0 }))
    }
}

impl Hub {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Resolves whenever pages, their projects or the agents change.
    pub fn watch(&self) -> watch::Receiver<()> {
        self.0.changed.subscribe()
    }

    fn notify(&self) {
        self.0.changed.send_replace(());
    }

    /// Connected pages, the most recently active first.
    pub fn pages(&self) -> Vec<PageInfo> {
        let state = self.state();
        let mut pages: Vec<_> = state.pages.values().collect();
        pages.sort_by_key(|page| std::cmp::Reverse(page.active));
        pages.into_iter().map(|page| page.info.clone()).collect()
    }

    pub fn page(&self, id: PageId) -> Option<PageInfo> {
        self.state().pages.get(&id).map(|page| page.info.clone())
    }

    /// Ask a page to do something. Dropping the future sends `cancel` to it.
    pub async fn request(
        &self,
        page: PageId,
        method: &str,
        params: Value,
        progress: Option<mpsc::UnboundedSender<Progress>>,
    ) -> Result<CommandResult> {
        let (done, answer) = oneshot::channel();
        let id = {
            let mut state = self.state();
            let id = state.tick();
            let target = state.pages.get_mut(&page).ok_or_else(gone)?;
            target.pending.insert(id, Pending { done, progress });
            let request = ToPage::Request { id, method: method.to_owned(), params };
            if target.out.send(request).is_err() {
                target.pending.remove(&id);
                return Err(gone());
            }
            id
        };
        let _guard = Cancel { hub: self, page, id };
        answer.await.unwrap_or_else(|_| Err(gone()))
    }

    /// Whether a page still owes an answer to someone.
    pub fn is_working(&self, page: PageId) -> bool {
        self.state().pages.get(&page).is_some_and(|page| !page.pending.is_empty())
    }

    /// Who is using the Companion right now. Shown in the editor and the tray.
    pub fn set_agents(&self, agents: Vec<AgentInfo>) {
        {
            let mut state = self.state();
            if state.agents == agents {
                return;
            }
            for page in state.pages.values() {
                let _ = page.out.send(ToPage::Agents { agents: agents.clone() });
            }
            state.agents = agents;
        }
        self.notify();
    }

    pub fn agents(&self) -> Vec<AgentInfo> {
        self.state().agents.clone()
    }

    /// A page said hello. What it must be sent comes out of the receiver, which
    /// ends when the page is removed.
    pub fn attach(
        &self,
        hello: PageHello,
        credential: CredentialId,
    ) -> (PageId, mpsc::UnboundedReceiver<ToPage>) {
        let (out, outbox) = mpsc::unbounded_channel();
        let id = {
            let mut state = self.state();
            let active = state.tick();
            let id = PageId(active);
            let _ = out.send(ToPage::Agents { agents: state.agents.clone() });
            let info = PageInfo {
                id,
                role: hello.role,
                access: hello.access,
                app_version: hello.app_version,
                project: hello.project,
            };
            let page = Page { info, credential, active, out, pending: HashMap::new() };
            state.pages.insert(id, page);
            id
        };
        self.notify();
        (id, outbox)
    }

    /// Everything a page says after its hello. Answers to requests nobody waits
    /// for any more are normal: a cancel and a response can cross.
    pub fn receive(&self, page: PageId, message: FromPage) {
        let mut state = self.state();
        let active = state.tick();
        let Some(target) = state.pages.get_mut(&page) else { return };
        match message {
            FromPage::Hello { .. } => {}
            FromPage::Progress { id, progress } => {
                if let Some(sink) = target.pending.get(&id).and_then(|p| p.progress.as_ref()) {
                    let _ = sink.send(progress);
                }
            }
            FromPage::Response { id, result, error } => {
                if let Some(pending) = target.pending.remove(&id) {
                    let _ = pending.done.send(match (result, error) {
                        (_, Some(error)) => Err(error),
                        (Some(result), None) => Ok(result),
                        (None, None) => Err(ApiError::internal("The editor sent an empty answer.")),
                    });
                }
            }
            FromPage::Event(event) => {
                match event {
                    PageEvent::Project { project } => target.info.project = project,
                    PageEvent::Access { access } => target.info.access = access,
                }
                target.active = active;
                drop(state);
                self.notify();
            }
        }
    }

    /// The page is gone: whoever waited for it learns so now.
    pub fn remove(&self, page: PageId) {
        let removed = self.state().pages.remove(&page);
        if let Some(page) = removed {
            let crashed = page.info.role == Role::Engine;
            for pending in page.pending.into_values() {
                let _ = pending.done.send(Err(if crashed { engine_gone() } else { gone() }));
            }
            self.notify();
        }
    }

    /// Close every page a credential opened.
    pub fn remove_credential(&self, credential: CredentialId) {
        let pages: Vec<_> = {
            let state = self.state();
            let owned = state.pages.iter().filter(|(_, page)| page.credential == credential);
            owned.map(|(id, _)| *id).collect()
        };
        for page in pages {
            self.remove(page);
        }
    }

    pub fn has_credential(&self, credential: CredentialId) -> bool {
        self.state().pages.values().any(|page| page.credential == credential)
    }
}

/// Withdraws a request nobody waits for any more.
struct Cancel<'a> {
    hub: &'a Hub,
    page: PageId,
    id: u64,
}

impl Drop for Cancel<'_> {
    fn drop(&mut self) {
        let mut state = self.hub.state();
        let Some(page) = state.pages.get_mut(&self.page) else { return };
        // Still pending means unanswered: after a response there is nothing to
        // cancel, and the entry is already gone.
        if page.pending.remove(&self.id).is_some() {
            let _ = page.out.send(ToPage::Cancel { id: self.id });
        }
    }
}

fn gone() -> ApiError {
    ApiError::new("page_gone", "The editor tab was closed or lost its connection.").status(409)
}

fn engine_gone() -> ApiError {
    ApiError::new("engine_gone", "The background editor stopped before it could answer.")
        .status(502)
}
