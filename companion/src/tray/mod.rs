//! The whole interface: an icon in the notification area and its menu.

use crate::app::{App, Exit};
use crate::config::{EDITOR_ORIGIN, VERSION};
use crate::hub::Role;
use crate::platform;
use crate::update::Stage;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(windows, target_os = "macos"))]
mod native;

#[cfg(target_os = "linux")]
pub use linux::show;
#[cfg(any(windows, target_os = "macos"))]
pub use native::run;

/// 64 by 64 RGBA, made by build.rs from assets/tray.png.
const ICON: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/tray.rgba"));
const ICON_SIZE: u32 = 64;

const NAME: &str = "SelfCut Companion";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    OpenEditor,
    OpenRenders,
    ForgetBrowsers,
    Update,
    Quit,
}

/// What the menu shows. Recomputed whole on every change, so that no line can
/// be left behind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Look {
    pub status: String,
    pub paired: bool,
    pub update: String,
    /// False while there is nothing to click for.
    pub can_update: bool,
}

/// One line of the menu, in order.
pub enum Line {
    Text(String),
    Item(Action, String, bool),
    Separator,
}

impl Look {
    pub fn of(app: &App, stage: &Stage) -> Self {
        let tabs = app.hub.pages().iter().filter(|page| page.role == Role::Tab).count();
        let agents: Vec<_> = app.hub.agents().into_iter().map(|agent| short(&agent.name)).collect();
        let status = match (tabs, agents.as_slice()) {
            (0, []) => "Ready, nothing connected".to_owned(),
            (_, []) => "Connected to the editor".to_owned(),
            (0, agents) => format!("{} is working", agents.join(", ")),
            (_, agents) => format!("{} is working in the editor", agents.join(", ")),
        };
        let (update, can_update) = match stage {
            Stage::Unknown | Stage::Failed => {
                (format!("Version {VERSION}, check for updates"), true)
            }
            Stage::Checking => ("Checking for updates...".to_owned(), false),
            Stage::Current => (format!("Version {VERSION}, up to date"), true),
            Stage::Ready(version) => (format!("Restart to update to {version}"), true),
            Stage::Unavailable => (format!("Version {VERSION}"), false),
        };
        Self { status, paired: app.auth.paired() > 0, update, can_update }
    }

    pub fn lines(&self) -> Vec<Line> {
        use Action::*;
        let item = |action, text: &str, enabled| Line::Item(action, text.to_owned(), enabled);
        vec![
            Line::Text(self.status.clone()),
            Line::Separator,
            item(OpenEditor, "Open SelfCut", true),
            item(OpenRenders, "Open renders folder", true),
            Line::Separator,
            item(ForgetBrowsers, "Forget paired browsers", self.paired),
            item(Update, &self.update, self.can_update),
            Line::Separator,
            item(Quit, "Quit", true),
        ]
    }
}

/// An agent chooses its own name.
fn short(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(40).collect();
    if name.trim().is_empty() { "An agent".into() } else { name }
}

pub fn act(app: &App, action: Action) {
    match action {
        Action::OpenEditor => platform::open(format!("{EDITOR_ORIGIN}/app/")),
        Action::OpenRenders => platform::open(app.renders_dir()),
        Action::ForgetBrowsers => app.forget_browsers(),
        Action::Update => app.updates.clicked(app),
        Action::Quit => app.exit(Exit::Quit),
    }
}

/// Resolves on the next change worth looking at again.
pub struct Changes {
    hub: tokio::sync::watch::Receiver<()>,
    stage: tokio::sync::watch::Receiver<Stage>,
}

impl Changes {
    pub fn new(app: &App) -> Self {
        Self { hub: app.hub.watch(), stage: app.updates.watch() }
    }

    pub async fn next(&mut self) {
        tokio::select! {
            _ = self.hub.changed() => {}
            _ = self.stage.changed() => {}
        }
        // A burst of edits in a tab is one change here.
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }

    pub fn look(&self, app: &App) -> Look {
        Look::of(app, &self.stage.borrow())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hub::AgentInfo;
    use crate::testing;

    #[tokio::test]
    async fn the_status_line_says_who_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let app = testing::app(dir.path());
        let status = || Look::of(&app, &Stage::Unknown).status;
        assert_eq!(status(), "Ready, nothing connected");
        testing::page(&app, Role::Tab, |_, _, _| async { Ok(Default::default()) });
        assert_eq!(status(), "Connected to the editor");
        let name = format!("Alexandre\n{}", "x".repeat(100));
        app.hub.set_agents(vec![AgentInfo { id: "1".into(), name }]);
        assert_eq!(status(), format!("Alexandre{} is working in the editor", "x".repeat(31)));
    }
}
