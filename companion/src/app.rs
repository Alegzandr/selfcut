use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::watch;
use tokio::time::Instant;

use crate::agent;
use crate::auth::{Auth, Owner};
use crate::config::{Config, VERSION, patience};
use crate::convert::Converts;
use crate::encode::Encodes;
use crate::engine::Engine;
use crate::error::{ApiError, Result};
use crate::ffmpeg::Ffmpeg;
use crate::files::Files;
use crate::hub::{CredentialId, Hub};
use crate::media::Media;
use crate::outputs::Outputs;
use crate::update::Updates;
use crate::util::{lock, private_dir, random_token};
use crate::{install, log, platform};

/// Everything shared, cheap to clone.
#[derive(Clone)]
pub struct App(Arc<Shared>);

pub struct Shared {
    pub config: Config,
    pub hub: Hub,
    pub engine: Engine,
    pub files: Files,
    pub media: Media,
    pub outputs: Outputs,
    pub activity: Activity,
    /// Projects, jobs and presence of the agents. Opaque to the rest.
    pub agent: agent::State,
    pub auth: Auth,
    pub ffmpeg: Ffmpeg,
    pub encodes: Encodes,
    pub converts: Converts,
    pub updates: Updates,
    pub presence: Presence,
    pub visit: Visit,
    /// What an agent process has to present. New at every start.
    pub secret: String,
    exit: watch::Sender<Option<Exit>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Quit,
    /// To run the version that was just installed.
    Restart,
}

impl Deref for App {
    type Target = Shared;
    fn deref(&self) -> &Shared {
        &self.0
    }
}

impl App {
    /// `config.port` is the port already bound.
    pub fn new(config: Config) -> Self {
        // Whoever starts for real has made it already; what matters is that its
        // absence is not what a test, or a support command, fails on.
        let _ = private_dir(&config.state_dir);
        let secret = random_token();
        let hub = Hub::default();
        let activity = Activity::default();
        let outputs = Outputs::new(&config.state_dir);
        let files = Files::new(&config);
        let ffmpeg = Ffmpeg::new(&config);
        let auth = Auth::new(&config.state_dir, &secret, config.pair_wait);
        Self(Arc::new(Shared {
            engine: Engine::new(&config, auth.clone(), hub.clone()),
            media: Media::new(files.clone(), &config.state_dir),
            encodes: Encodes::new(&config, ffmpeg.clone(), outputs.clone(), activity.clone()),
            converts: Converts::new(&config, ffmpeg.clone(), activity.clone()),
            agent: agent::State::default(),
            updates: Updates::default(),
            presence: Presence::default(),
            visit: Visit::default(),
            exit: watch::channel(None).0,
            hub,
            files,
            outputs,
            activity,
            auth,
            ffmpeg,
            secret,
            config,
        }))
    }

    /// The contract's `Status`: what `GET /v1/status` answers.
    pub async fn status(&self) -> Value {
        let ffmpeg = match self.ffmpeg.find().await {
            Some(found) => json!({ "available": true, "version": found.version }),
            None => json!({ "available": false }),
        };
        json!({
            "version": VERSION,
            "platform": platform::NAME,
            "mcp": { "command": install::command(), "args": ["mcp"] },
            "ffmpeg": ffmpeg,
            "formats": self.ffmpeg.formats().await,
            "folders": {
                "projects": self.config.projects_dir,
                "renders": self.config.renders_dir,
            },
            "agents": self.hub.agents(),
        })
    }

    /// A `selfcut://` link, from the system or from a second launch.
    pub fn open_link(&self, link: &str) -> Result<()> {
        let bad = || ApiError::new("invalid_link", "This is not a link the Companion knows.");
        let rest = link.get(10..).filter(|_| crate::config::is_link(link)).ok_or_else(bad)?;
        let (action, query) = rest.split_once('?').unwrap_or((rest, ""));
        // Some systems normalize `selfcut://pair` to `selfcut://pair/`.
        match action.trim_end_matches('/').to_ascii_lowercase().as_str() {
            "launch" => {
                self.visit.expect();
                Ok(())
            }
            "pair" => {
                let code = query.split('&').find_map(|pair| pair.strip_prefix("code="));
                log!("pairing link received");
                self.auth.expect_code(code.ok_or_else(bad)?)?;
                self.visit.expect();
                Ok(())
            }
            _ => Err(bad()),
        }
    }

    /// The page is gone. The other tabs of its browser are not.
    pub fn drop_work_of(&self, owner: &Owner) {
        self.encodes.abort_of(|known| known == owner);
        self.converts.cancel_of(|known| known == owner);
    }

    pub fn revoke(&self, credential: CredentialId) {
        self.hub.remove_credential(credential);
        self.encodes.abort_of(|known| known.credential == credential);
        self.converts.cancel_of(|known| known.credential == credential);
    }

    pub fn forget_browsers(&self) {
        for credential in self.auth.forget_all() {
            self.revoke(credential);
        }
        log!("paired browsers forgotten");
    }

    /// Nothing connected, nothing running: a restart would go unnoticed.
    pub fn is_idle(&self) -> bool {
        self.hub.pages().is_empty()
            && self.hub.agents().is_empty()
            && !self.engine.is_running()
            && !self.activity.is_busy()
    }

    pub fn exit(&self, how: Exit) {
        self.exit.send_replace(Some(how));
    }

    pub fn is_exiting(&self) -> bool {
        self.exit.borrow().is_some()
    }

    pub async fn exiting(&self) -> Exit {
        let mut exit = self.exit.subscribe();
        match exit.wait_for(Option::is_some).await {
            Ok(how) => how.unwrap_or(Exit::Quit),
            Err(_) => Exit::Quit,
        }
    }

    /// What must not wait for the next occasion to notice. Forever.
    pub async fn housekeeping(self) {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            self.engine.shutdown_if_idle().await;
            self.encodes.abort_idle();
            self.converts.expire();
        }
    }

    /// Ends the app once the editor it was there for is closed, and nobody else
    /// is using it. One that no editor ever came to stays.
    pub async fn leave_with_the_editor(self) {
        loop {
            tokio::time::sleep(patience(Duration::from_secs(1))).await;
            if !self.is_idle() {
                self.visit.extend();
            } else if self.visit.is_over() {
                // An update that waits for this moment is started now, while
                // this version is there to watch it. It leaves in its turn.
                let how = if self.updates.is_ready() { Exit::Restart } else { Exit::Quit };
                log!("the editor is closed");
                return self.exit(how);
            }
        }
    }

    pub fn renders_dir(&self) -> PathBuf {
        let folder = &self.config.renders_dir;
        let _ = std::fs::create_dir_all(folder);
        folder.clone()
    }
}

/// The pages with a WebSocket open. One that reconnects has two for a moment.
#[derive(Clone, Default)]
pub struct Presence(Arc<Mutex<Vec<Owner>>>);

pub struct Present(Presence, Owner);

impl Presence {
    pub fn enter(&self, owner: Owner) -> Present {
        lock(&self.0).push(owner.clone());
        Present(self.clone(), owner)
    }

    pub fn has(&self, owner: &Owner) -> bool {
        lock(&self.0).contains(owner)
    }
}

impl Drop for Present {
    fn drop(&mut self) {
        let mut present = lock(&self.0.0);
        if let Some(at) = present.iter().position(|owner| *owner == self.1) {
            present.swap_remove(at);
        }
    }
}

/// How long the page behind a link gets to connect: the browser may first ask
/// its own question about the local network.
const ARRIVES: Duration = Duration::from_secs(120);
/// How long after the last tab is gone. A reload is back well before.
const LEAVES: Duration = Duration::from_secs(10);

/// Until when the app stays for the editor. `None` when it was not started for
/// one and none came: it then stays until it is told to quit.
#[derive(Clone, Default)]
pub struct Visit(Arc<Mutex<Option<Instant>>>);

impl Visit {
    /// A page is on its way, or went silent without leaving.
    pub fn expect(&self) {
        self.stay(ARRIVES);
    }

    /// The page is there: from now on only its leaving counts.
    pub fn begin(&self) {
        *lock(&self.0) = Some(Instant::now() + patience(LEAVES));
    }

    fn stay(&self, time: Duration) {
        let until = Instant::now() + patience(time);
        let mut known = lock(&self.0);
        *known = Some(known.map_or(until, |at| at.max(until)));
    }

    /// Someone is still there.
    fn extend(&self) {
        if self.is_on() {
            self.stay(LEAVES);
        }
    }

    pub fn is_on(&self) -> bool {
        lock(&self.0).is_some()
    }

    fn is_over(&self) -> bool {
        lock(&self.0).is_some_and(|at| Instant::now() >= at)
    }
}

/// Counts the work that must not be interrupted by an update: hold a guard for
/// as long as a job runs, whether or not anyone is waiting for it.
#[derive(Clone, Default)]
pub struct Activity(Arc<AtomicUsize>);

#[must_use]
pub struct Busy(Arc<AtomicUsize>);

impl Activity {
    pub fn begin(&self) -> Busy {
        self.0.fetch_add(1, Ordering::AcqRel);
        Busy(self.0.clone())
    }

    pub fn is_busy(&self) -> bool {
        self.0.load(Ordering::Acquire) > 0
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}
