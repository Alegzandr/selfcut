//! The whole interface: an icon in the notification area and its menu.

use crate::app::{App, Exit};
use crate::config::EDITOR_ORIGIN;
use crate::hub::Role;
use crate::platform;
use crate::update::Version;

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

const NAME: &str = concat!("SelfCut Companion ", env!("CARGO_PKG_VERSION"));

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    OpenEditor,
    OpenRenders,
    ForgetBrowsers,
    Restart,
    Quit,
}

/// What the icon shows. Recomputed whole on every change, so that nothing can be
/// left behind.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Look {
    /// Under the pointer, and not in the menu: there is nothing to click for.
    pub status: String,
    pub paired: bool,
    /// Installed, and used from the next start.
    pub update: Option<Version>,
}

/// One line of the menu, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    Item(Action, String),
    Separator,
}

impl Look {
    pub fn of(app: &App, update: Option<Version>) -> Self {
        let tabs = app.hub.pages().iter().filter(|page| page.role == Role::Tab).count();
        let agents: Vec<_> = app.hub.agents().into_iter().map(|agent| short(&agent.name)).collect();
        let status = match (tabs, agents.as_slice()) {
            (0, []) => "Ready, nothing connected".to_owned(),
            (_, []) => "Connected to the editor".to_owned(),
            (0, agents) => format!("{} is working", agents.join(", ")),
            (_, agents) => format!("{} is working in the editor", agents.join(", ")),
        };
        Self { status, paired: app.auth.paired() > 0, update }
    }

    /// Every line does something. What has no use at the moment is left out
    /// rather than disabled: on Windows a disabled line still lights up under
    /// the pointer, and then ignores the click.
    pub fn lines(&self) -> Vec<Line> {
        use Action::*;
        let item = |action, text: &str| Line::Item(action, text.to_owned());
        let mut lines = vec![
            item(OpenEditor, "Open SelfCut"),
            item(OpenRenders, "Open renders folder"),
            Line::Separator,
        ];
        if self.paired {
            lines.push(item(ForgetBrowsers, "Forget paired browsers"));
            lines.push(Line::Separator);
        }
        if let Some(version) = self.update {
            lines.push(item(Restart, &format!("Restart to update to {version}")));
        }
        lines.push(item(Quit, "Quit"));
        lines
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
        Action::Restart => app.exit(Exit::Restart),
        Action::Quit => app.exit(Exit::Quit),
    }
}

/// Resolves on the next change worth looking at again.
pub struct Changes {
    hub: tokio::sync::watch::Receiver<()>,
    update: tokio::sync::watch::Receiver<Option<Version>>,
}

impl Changes {
    pub fn new(app: &App) -> Self {
        Self { hub: app.hub.watch(), update: app.updates.watch() }
    }

    pub async fn next(&mut self) {
        tokio::select! {
            _ = self.hub.changed() => {}
            _ = self.update.changed() => {}
        }
        // A burst of edits in a tab is one change here.
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }

    pub fn look(&self, app: &App) -> Look {
        Look::of(app, *self.update.borrow())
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
        let status = || Look::of(&app, None).status;
        assert_eq!(status(), "Ready, nothing connected");
        testing::page(&app, Role::Tab, |_, _, _| async { Ok(Default::default()) });
        assert_eq!(status(), "Connected to the editor");
        let name = format!("Alexandre\n{}", "x".repeat(100));
        app.hub.set_agents(vec![AgentInfo { id: "1".into(), name }]);
        assert_eq!(status(), format!("Alexandre{} is working in the editor", "x".repeat(31)));
    }

    #[test]
    fn the_menu_has_only_what_can_be_used() {
        let lines = |paired, update| Look { status: String::new(), paired, update }.lines();
        let actions = |lines: Vec<Line>| -> Vec<_> {
            assert!(lines.windows(2).all(|pair| pair[0] != pair[1]), "{lines:?}");
            let action = |line| match line {
                Line::Item(action, _) => Some(action),
                Line::Separator => None,
            };
            lines.into_iter().filter_map(action).collect()
        };
        use Action::*;
        assert_eq!(actions(lines(false, None)), [OpenEditor, OpenRenders, Quit]);
        assert_eq!(
            actions(lines(true, Version::parse("9.0.0"))),
            [OpenEditor, OpenRenders, ForgetBrowsers, Restart, Quit]
        );
    }

    /// With every tab closed, no page leaving says so.
    #[tokio::test]
    async fn forgetting_browsers_is_noticed_with_none_connected() {
        let dir = tempfile::tempdir().unwrap();
        let app = testing::app(dir.path());
        let mut changes = Changes::new(&app);
        app.revoke(crate::hub::CredentialId(1));
        let soon = std::time::Duration::from_secs(5);
        tokio::time::timeout(soon, changes.next()).await.expect("nothing was said");
    }
}
