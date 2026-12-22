//! The headless page that holds the projects no tab has open.
//!
//! The user's own Chrome, Edge or Chromium, without a window, with a profile
//! that is thrown away. It talks to the Companion like any tab does, over the
//! WebSocket: no debugging port, which anything on the machine could drive.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::process::{Child, Command};
use tokio::sync::Mutex as AsyncMutex;

use crate::auth::Auth;
use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::ffmpeg::tail;
use crate::hub::{Hub, PageId, Role};
use crate::log;
use crate::platform::Tree;
use crate::scratch::Scratch;
use crate::util::lock;
use crate::web;

/// A cold browser on a slow disk, with a virus scanner in the way.
const LAUNCH: Duration = Duration::from_secs(45);

#[derive(Clone)]
pub struct Engine(Arc<Inner>);

struct Inner {
    config: Config,
    auth: Auth,
    hub: Hub,
    slot: AsyncMutex<Option<Running>>,
    holds: Arc<AtomicUsize>,
    used: Mutex<Instant>,
    #[cfg(test)]
    fake: std::sync::OnceLock<FakeLaunch>,
}

#[cfg(test)]
type FakeLaunch =
    Box<dyn Fn() -> futures_util::future::BoxFuture<'static, Result<PageId>> + Send + Sync>;

/// Fields go in this order: the processes end before their folder is removed.
struct Running {
    page: PageId,
    child: Child,
    _tree: Tree,
    _profile: Scratch,
}

/// Keeps the engine from being shut down for idleness while it is alive.
#[must_use]
pub struct EngineHold(Engine);

impl Engine {
    pub fn new(config: &Config, auth: Auth, hub: Hub) -> Self {
        Self(Arc::new(Inner {
            config: config.clone(),
            auth,
            hub,
            slot: AsyncMutex::default(),
            holds: Arc::default(),
            used: Mutex::new(Instant::now()),
            #[cfg(test)]
            fake: std::sync::OnceLock::new(),
        }))
    }

    /// Launch or reuse the engine, and wait until its page said `hello`.
    /// A new `PageId` means a new page: whatever the old one had loaded is gone.
    pub async fn ensure(&self) -> Result<PageId> {
        #[cfg(test)]
        if let Some(launch) = self.0.fake.get() {
            return launch().await;
        }
        let mut slot = self.0.slot.lock().await;
        if let Some(running) = slot.as_mut() {
            if running.is_alive(&self.0.hub) {
                self.touch();
                return Ok(running.page);
            }
            log!("engine lost");
            self.stop(slot.take()).await;
        }
        let running = self.launch().await.inspect_err(|err| log!("engine: {}", err.code))?;
        self.touch();
        log!("engine ready");
        Ok(slot.insert(running).page)
    }

    async fn launch(&self) -> Result<Running> {
        let config = &self.0.config;
        if config.app_url.is_none() && !web::is_embedded() {
            return Err(ApiError::new(
                "engine_missing",
                "This build of the Companion carries no editor. Build it with \
                 `npm run companion:build`, or point --app-url at a dev server.",
            )
            .status(503));
        }
        let browser = self.browser().ok_or_else(|| {
            ApiError::new(
                "browser_missing",
                "Working without an open tab needs Chrome, Edge or Chromium, and none was found. \
                 Install one, or open the project in the SelfCut editor and connect it.",
            )
            .status(503)
        })?;
        let profile = profile(&browser, config).map_err(|err| failed(&err.to_string()))?;

        // The ticket goes through a file only this user can read. On the
        // command line, every user of the machine could see it in time.
        let start = profile.path().join("start.html");
        let ticket = self.0.auth.engine_ticket();
        let page = match &config.app_url {
            None => format!("http://127.0.0.1:{}/app/#engine={ticket}", config.port),
            Some(url) => {
                format!("{url}#engine={ticket}&companion=http://127.0.0.1:{}", config.port)
            }
        };
        let page = serde_json::to_string(&page).map_err(|err| failed(&err.to_string()))?;
        std::fs::write(&start, format!("<script>location.replace({page})</script>"))
            .map_err(|err| failed(&err.to_string()))?;

        let mut command = Command::new(&browser);
        command
            .arg("--headless=new")
            .arg(switch("--user-data-dir=", &profile.path().join("profile")))
            .args(SWITCHES)
            .args(&config.browser_args)
            .arg(file_url(&start))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        Tree::prepare(command.as_std_mut());
        let mut child = command.spawn().map_err(|err| failed(&err.to_string()))?;
        let tree = Tree::adopt(&child, profile.path()).map_err(|err| failed(&err.to_string()))?;
        let complaints = tokio::spawn(tail(child.stderr.take().expect("piped")));

        let deadline = tokio::time::Instant::now() + LAUNCH;
        let mut changed = self.0.hub.watch();
        loop {
            let pages = self.0.hub.pages();
            if let Some(page) = pages.into_iter().find(|page| page.role == Role::Engine) {
                return Ok(Running { page: page.id, child, _tree: tree, _profile: profile });
            }
            tokio::select! {
                _ = changed.changed() => {}
                status = child.wait() => {
                    drop(tree);
                    let why = complaints.await.unwrap_or_default();
                    let status = status.map(|status| status.to_string()).unwrap_or_default();
                    return Err(failed(&format!("it ended at once ({status}). {why}")));
                }
                () = tokio::time::sleep_until(deadline) => {
                    return Err(failed("the editor did not come up in time"));
                }
            }
        }
    }

    async fn stop(&self, running: Option<Running>) {
        if let Some(mut running) = running {
            self.0.hub.remove(running.page);
            let _ = running.child.start_kill();
            drop(running._tree);
            let _ = tokio::time::timeout(Duration::from_secs(5), running.child.wait()).await;
        }
    }

    /// The browser the engine would run in, when one was found.
    pub fn browser(&self) -> Option<PathBuf> {
        let config = &self.0.config;
        match &config.browser {
            Some(browser) => browser.is_file().then(|| browser.clone()),
            None => browsers(config.home.as_deref()).into_iter().find(|path| path.is_file()),
        }
    }

    pub fn hold(&self) -> EngineHold {
        self.0.holds.fetch_add(1, Ordering::AcqRel);
        EngineHold(self.clone())
    }

    fn touch(&self) {
        *lock(&self.0.used) = Instant::now();
    }

    /// Whether a browser is up. Launching counts.
    pub fn is_running(&self) -> bool {
        self.0.slot.try_lock().map_or(true, |slot| slot.is_some())
    }

    /// Called now and then: gives the memory back once nobody needs the page.
    pub async fn shutdown_if_idle(&self) {
        let Ok(mut slot) = self.0.slot.try_lock() else { return };
        let Some(running) = slot.as_mut() else { return };
        if running.is_alive(&self.0.hub) {
            let held = self.0.holds.load(Ordering::Acquire) > 0;
            if held || self.0.hub.is_working(running.page) {
                self.touch();
                return;
            }
            if lock(&self.0.used).elapsed() < self.0.config.engine_idle {
                return;
            }
        }
        log!("engine stopped: idle");
        self.stop(slot.take()).await;
    }

    pub async fn shutdown(&self) {
        let mut slot = self.0.slot.lock().await;
        self.stop(slot.take()).await;
    }

    /// Resolve `ensure` through a closure instead of launching a browser.
    #[cfg(test)]
    pub fn fake<F, Fut>(&self, launch: F)
    where
        F: Fn() -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<PageId>> + Send + 'static,
    {
        let launch: FakeLaunch = Box::new(move || Box::pin(launch()));
        assert!(self.0.fake.set(launch).is_ok(), "the engine is already faked");
    }
}

impl Running {
    fn is_alive(&mut self, hub: &Hub) -> bool {
        hub.page(self.page).is_some() && matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for EngineHold {
    fn drop(&mut self) {
        self.0.touch();
        self.0.0.holds.fetch_sub(1, Ordering::AcqRel);
    }
}

fn failed(why: &str) -> ApiError {
    ApiError::new("engine_failed", format!("The background browser could not start: {why}"))
        .status(502)
}

fn switch(name: &str, value: &Path) -> std::ffi::OsString {
    let mut switch = std::ffi::OsString::from(name);
    switch.push(value);
    switch
}

fn file_url(path: &Path) -> String {
    let mut url = String::from("file://");
    // C:\Users, where unix paths bring the third slash themselves.
    if cfg!(windows) {
        url.push('/');
    }
    for c in path.to_string_lossy().chars() {
        match c {
            '\\' if cfg!(windows) => url.push('/'),
            '%' | '#' | '?' | ' ' => url.push_str(&format!("%{:02X}", c as u32)),
            _ => url.push(c),
        }
    }
    url
}

/// No sandbox switch: it stays as the browser has it, and only the environment
/// variable for extra switches can change that.
const SWITCHES: &[&str] = &[
    "--no-first-run",
    "--no-default-browser-check",
    // A page nobody looks at is what browsers slow down first.
    "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    "--disable-renderer-backgrounding",
    "--autoplay-policy=no-user-gesture-required",
    "--mute-audio",
    // It is there to edit, not to phone home, update itself or remember anything.
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-domain-reliability",
    "--disable-extensions",
    "--disable-sync",
    "--disable-breakpad",
    "--metrics-recording-only",
    "--no-pings",
    "--no-service-autorun",
    // Nobody is there to answer a keychain prompt.
    "--password-store=basic",
    "--use-mock-keychain",
    "--window-size=1280,800",
];

fn profile(browser: &Path, config: &Config) -> std::io::Result<Scratch> {
    // A snap sees neither hidden folders nor, in particular, our state folder,
    // only the one it was given.
    let snap = browser.starts_with("/snap");
    if let Some(home) = config.home.as_ref().filter(|_| snap) {
        return Scratch::new(&home.join("snap/chromium/common/selfcut-companion"));
    }
    Scratch::new(&config.state_dir)
}

/// Where a Chromium that decodes everything is usually found, best first.
fn browsers(home: Option<&Path>) -> Vec<PathBuf> {
    let home = home.unwrap_or(Path::new("/"));
    if cfg!(windows) {
        let apps = [
            r"Google\Chrome\Application\chrome.exe",
            r"Microsoft\Edge\Application\msedge.exe",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
            r"Chromium\Application\chrome.exe",
        ];
        let folders = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "LOCALAPPDATA"];
        let folders: Vec<_> =
            folders.iter().filter_map(std::env::var_os).map(PathBuf::from).collect();
        apps.iter().flat_map(|app| folders.iter().map(move |folder| folder.join(app))).collect()
    } else if cfg!(target_os = "macos") {
        let apps = ["Google Chrome", "Microsoft Edge", "Brave Browser", "Chromium"];
        apps.iter()
            .flat_map(|app| {
                let inside = format!("Applications/{app}.app/Contents/MacOS/{app}");
                [Path::new("/").join(&inside), home.join(&inside)]
            })
            .collect()
    } else {
        let names = [
            "google-chrome-stable",
            "google-chrome",
            "microsoft-edge-stable",
            "microsoft-edge",
            "brave-browser",
            "brave",
            "chromium",
        ];
        let path = std::env::var_os("PATH").unwrap_or_default();
        let folders: Vec<_> = std::env::split_paths(&path)
            .chain(["/usr/bin", "/usr/local/bin", "/snap/bin"].map(PathBuf::from))
            .filter(|folder| folder.is_absolute())
            .collect();
        let on_path = names.iter().flat_map(|name| folders.iter().map(move |dir| dir.join(name)));
        // Last, because on Ubuntu it is a script that leads to the snap.
        let last = folders.iter().map(|folder| folder.join("chromium-browser"));
        on_path.chain([PathBuf::from("/opt/google/chrome/chrome")]).chain(last).collect()
    }
}
