//! Windows and macOS: both want the icon, its menu and their event loop on the
//! main thread, so the server lives on the runtime's threads and only messages
//! cross over.

use tray_icon::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tray_icon::{Icon, TrayIcon, TrayIconBuilder};

use super::{Action, Changes, ICON, ICON_SIZE, Line, Look, NAME, act};
use crate::app::App;
use crate::log;

/// Lives on the main thread.
struct Shown {
    icon: TrayIcon,
    items: Vec<Option<MenuItem>>,
}

impl Shown {
    fn new(look: &Look) -> tray_icon::Result<Self> {
        let menu = Menu::new();
        let mut items = Vec::new();
        for line in look.lines() {
            let item = match line {
                Line::Separator => {
                    let _ = menu.append(&PredefinedMenuItem::separator());
                    items.push(None);
                    continue;
                }
                Line::Text(text) => MenuItem::new(plain(&text), false, None),
                Line::Item(action, text, enabled) => {
                    MenuItem::with_id(action.id(), plain(&text), enabled, None)
                }
            };
            let _ = menu.append(&item);
            items.push(Some(item));
        }
        let mut icon = TrayIconBuilder::new().with_menu(Box::new(menu)).with_tooltip(NAME);
        if let Ok(image) = Icon::from_rgba(ICON.to_vec(), ICON_SIZE, ICON_SIZE) {
            icon = icon.with_icon(image);
        }
        Ok(Self { icon: icon.build()?, items })
    }

    fn update(&self, look: &Look) {
        for (item, line) in self.items.iter().zip(look.lines()) {
            match (item, line) {
                (Some(item), Line::Text(text)) => item.set_text(plain(&text)),
                (Some(item), Line::Item(_, text, enabled)) => {
                    item.set_text(plain(&text));
                    item.set_enabled(enabled);
                }
                _ => {}
            }
        }
        let _ = self.icon.set_tooltip(Some(format!("{NAME}: {}", look.status)));
    }
}

/// A single ampersand would mark the next letter as a shortcut.
fn plain(text: &str) -> String {
    text.replace('&', "&&")
}

const ACTIONS: [Action; 5] =
    [Action::OpenEditor, Action::OpenRenders, Action::ForgetBrowsers, Action::Update, Action::Quit];

impl Action {
    fn id(self) -> String {
        format!("{self:?}")
    }
}

/// Clicks arrive on the main thread and are handled on the runtime: some of
/// them block, and the menu must not.
fn listen(app: &App, runtime: &tokio::runtime::Handle) {
    let (app, runtime) = (app.clone(), runtime.clone());
    MenuEvent::set_event_handler(Some(move |event: MenuEvent| {
        if let Some(action) = ACTIONS.into_iter().find(|action| event.id() == action.id()) {
            let app = app.clone();
            runtime.spawn(async move { act(&app, action) });
        }
    }));
}

/// Follow the state of the app from the runtime, and hand each new look over.
async fn follow(app: App, mut show: impl FnMut(Look) -> bool) {
    let mut changes = Changes::new(&app);
    let mut last = None;
    loop {
        let look = changes.look(&app);
        if last.as_ref() != Some(&look) {
            last = Some(look.clone());
            if !show(look) {
                return;
            }
        }
        changes.next().await;
    }
}

/// Runs the tray on the main thread until the app is asked to exit.
#[cfg(windows)]
pub fn run(app: &App, runtime: &tokio::runtime::Handle) {
    use std::sync::mpsc;

    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, MSG, PostThreadMessageW, TranslateMessage, WM_APP, WM_QUIT,
    };

    // SAFETY: no preconditions.
    let thread = unsafe { GetCurrentThreadId() };
    let shown = Shown::new(&Changes::new(app).look(app));
    let shown = match shown {
        Ok(shown) => shown,
        Err(err) => {
            log!("no tray: {err}");
            runtime.block_on(app.exiting());
            return;
        }
    };
    listen(app, runtime);
    let (looks, pending) = mpsc::channel();
    runtime.spawn(follow(app.clone(), move |look| {
        // SAFETY: a thread id that is no longer valid makes the call fail.
        looks.send(look).is_ok() && unsafe { PostThreadMessageW(thread, WM_APP, 0, 0) } != 0
    }));
    let ending = app.clone();
    runtime.spawn(async move {
        ending.exiting().await;
        // SAFETY: as above.
        unsafe { PostThreadMessageW(thread, WM_QUIT, 0, 0) };
    });

    // SAFETY: a zeroed MSG is valid, and it outlives each call it is passed to.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, std::ptr::null_mut(), 0, 0) > 0 {
            if message.hwnd.is_null() && message.message == WM_APP {
                pending.try_iter().for_each(|look| shown.update(&look));
            } else {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
}

/// The same with the loop macOS requires, which is also what `selfcut://` links
/// are delivered through: as an Apple Event, never as an argument.
#[cfg(target_os = "macos")]
pub fn run(app: &App, runtime: &tokio::runtime::Handle) {
    use tao::event::{Event, StartCause};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
    use tao::platform::run_return::EventLoopExtRunReturn;

    enum Message {
        Look(Look),
        Exit,
    }

    let mut events = EventLoopBuilder::with_user_event().build();
    // No Dock icon and no menu bar, also when run outside the bundle whose
    // Info.plist says so.
    events.set_activation_policy(ActivationPolicy::Accessory);
    let proxy = events.create_proxy();
    runtime.spawn(follow(app.clone(), move |look| proxy.send_event(Message::Look(look)).is_ok()));
    let proxy = events.create_proxy();
    let ending = app.clone();
    runtime.spawn(async move {
        ending.exiting().await;
        let _ = proxy.send_event(Message::Exit);
    });
    listen(app, runtime);

    let mut shown = None;
    events.run_return(|event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            // Before this the status bar does not take items.
            Event::NewEvents(StartCause::Init) => match Shown::new(&Changes::new(app).look(app)) {
                Ok(new) => shown = Some(new),
                Err(err) => log!("no tray: {err}"),
            },
            Event::UserEvent(Message::Look(look)) => {
                if let Some(shown) = &shown {
                    shown.update(&look);
                }
            }
            Event::UserEvent(Message::Exit) => *flow = ControlFlow::Exit,
            Event::Opened { urls } => {
                for url in urls {
                    if let Err(err) = app.open_link(url.as_str()) {
                        log!("link refused: {}", err.code);
                    }
                }
            }
            _ => {}
        }
    });
}
