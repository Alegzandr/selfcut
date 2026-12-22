//! StatusNotifierItem over D-Bus, spoken directly: no GTK, no library to find.

use ksni::menu::{MenuItem, StandardItem};
use ksni::{Icon, ToolTip, Tray, TrayMethods};

use super::{Action, Changes, ICON, ICON_SIZE, Line, Look, NAME, act};
use crate::app::App;
use crate::log;

struct Item {
    app: App,
    look: Look,
}

/// Runs until the app ends. A desktop without a tray, or no desktop at all, is
/// a server without an icon and not an error.
pub async fn show(app: App) {
    let mut changes = Changes::new(&app);
    let item = Item { look: changes.look(&app), app: app.clone() };
    // The tray host may come up after us, at login, or be an extension the user
    // turns on later: register anyway and wait for it.
    let handle = match item.assume_sni_available(true).spawn().await {
        Ok(handle) => handle,
        Err(err) => return log!("no tray: {err}"),
    };
    loop {
        changes.next().await;
        let look = changes.look(&app);
        if handle.update(|item| item.look = look).await.is_none() {
            return;
        }
    }
}

impl Tray for Item {
    /// There is no window to show, so a click means the menu.
    const MENU_ON_ACTIVATE: bool = true;

    fn id(&self) -> String {
        "selfcut-companion".into()
    }

    fn title(&self) -> String {
        NAME.into()
    }

    fn icon_pixmap(&self) -> Vec<Icon> {
        let data = ICON.chunks_exact(4).flat_map(|p| [p[3], p[0], p[1], p[2]]).collect();
        vec![Icon { width: ICON_SIZE as i32, height: ICON_SIZE as i32, data }]
    }

    fn tool_tip(&self) -> ToolTip {
        let description = self.look.status.clone();
        ToolTip { title: NAME.into(), description, ..Default::default() }
    }

    fn menu(&self) -> Vec<MenuItem<Self>> {
        let lines = self.look.lines().into_iter().map(|line| match line {
            Line::Separator => MenuItem::Separator,
            Line::Text(text) => item(None, &text, false),
            Line::Item(action, text, enabled) => item(Some(action), &text, enabled),
        });
        lines.collect()
    }
}

fn item(action: Option<Action>, text: &str, enabled: bool) -> MenuItem<Item> {
    StandardItem {
        // A single underscore would mark the next letter as a shortcut.
        label: text.replace('_', "__"),
        enabled,
        activate: Box::new(move |item: &mut Item| {
            if let Some(action) = action {
                act(&item.app, action);
            }
        }),
        ..Default::default()
    }
    .into()
}
