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
    lines: Vec<Line>,
}

impl Shown {
    fn new(look: &Look) -> tray_icon::Result<Self> {
        let lines = look.lines();
        let mut icon =
            TrayIconBuilder::new().with_menu(Box::new(menu(&lines))).with_tooltip(tooltip(look));
        if let Ok(image) = Icon::from_rgba(ICON.to_vec(), ICON_SIZE, ICON_SIZE) {
            icon = icon.with_icon(image);
        }
        Ok(Self { icon: icon.build()?, lines })
    }

    /// Not while a click on the menu is still on its way: it would be looked up
    /// in the new one, and not be found.
    fn update(&mut self, look: &Look) {
        let lines = look.lines();
        if lines != self.lines {
            self.icon.set_menu(Some(Box::new(menu(&lines))));
            self.lines = lines;
        }
        let _ = self.icon.set_tooltip(Some(tooltip(look)));
    }
}

fn menu(lines: &[Line]) -> Menu {
    let menu = Menu::new();
    for line in lines {
        let _ = match line {
            Line::Separator => menu.append(&PredefinedMenuItem::separator()),
            Line::Item(action, text) => {
                menu.append(&MenuItem::with_id(action.id(), plain(text), true, None))
            }
        };
    }
    menu
}

/// Windows has room for 127 characters, and cuts without ending the text.
fn tooltip(look: &Look) -> String {
    format!("{NAME}\n{}", look.status).chars().take(100).collect()
}

/// A single ampersand would mark the next letter as a shortcut.
fn plain(text: &str) -> String {
    text.replace('&', "&&")
}

const ACTIONS: [Action; 5] = [
    Action::OpenEditor,
    Action::OpenRenders,
    Action::ForgetBrowsers,
    Action::Restart,
    Action::Quit,
];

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
    use std::ptr::null_mut;
    use std::sync::mpsc;

    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, MSG, PM_REMOVE, PeekMessageW, PostMessageW,
        PostThreadMessageW, TranslateMessage, WM_APP, WM_CANCELMODE,
    };

    // SAFETY: no preconditions.
    let thread = unsafe { GetCurrentThreadId() };
    let shown = Shown::new(&Changes::new(app).look(app));
    let mut shown = match shown {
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
    // While the menu is open the system reads our messages in place of the loop
    // below, and throws away those it does not know. So this one closes the menu
    // first, and is said again until it is heard.
    let (ending, window) = (app.clone(), shown.icon.window_handle() as usize);
    let closing = runtime.spawn(async move {
        ending.exiting().await;
        loop {
            // SAFETY: a window or thread that is gone makes the calls fail.
            unsafe {
                PostMessageW(window as HWND, WM_CANCELMODE, 0, 0);
                PostThreadMessageW(thread, WM_APP, 0, 0);
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    });

    // SAFETY: a zeroed MSG is valid, and it outlives each call it is passed to.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while !app.is_exiting() && GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            loop {
                TranslateMessage(&message);
                DispatchMessageW(&message);
                if PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) == 0 {
                    break;
                }
            }
            // After any message, since the one that came with a look may be among
            // those an open menu threw away.
            if let Some(look) = pending.try_iter().last() {
                shown.update(&look);
            }
        }
    }
    closing.abort();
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
                if let Some(shown) = &mut shown {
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

#[cfg(all(test, windows))]
mod tests {
    use std::sync::mpsc;
    use std::time::Duration;

    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AppendMenuW, CreatePopupMenu, FindWindowW, KillTimer, MF_STRING, SetTimer, TPM_LEFTALIGN,
        TrackPopupMenu,
    };

    use super::*;
    use crate::app::Exit;
    use crate::platform::wide;
    use crate::testing;

    /// What a click on the icon does: inside this call, the system reads the
    /// messages of the thread in place of our loop.
    unsafe extern "system" fn open_a_menu(_: HWND, _: u32, timer: usize, _: u32) {
        // SAFETY: a window and a menu of this thread, and strings that live on.
        unsafe {
            KillTimer(std::ptr::null_mut(), timer);
            let icon = FindWindowW(wide("tray_icon_app").as_ptr(), std::ptr::null());
            assert!(!icon.is_null());
            let menu = CreatePopupMenu();
            AppendMenuW(menu, MF_STRING, 1, wide("Open").as_ptr());
            TrackPopupMenu(menu, TPM_LEFTALIGN, 0, 0, 0, icon, std::ptr::null());
        }
    }

    #[test]
    fn it_ends_also_while_its_menu_is_open() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().to_owned();
        let (ended, end) = mpsc::channel();
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Runtime::new().unwrap();
            let app = runtime.block_on(async { testing::app(&state) });
            // SAFETY: a timer of this thread, which the loop under test serves.
            unsafe { SetTimer(std::ptr::null_mut(), 0, 200, Some(open_a_menu)) };
            let leaving = app.clone();
            runtime.spawn(async move {
                tokio::time::sleep(Duration::from_secs(2)).await;
                leaving.exit(Exit::Quit);
            });
            run(&app, runtime.handle());
            ended.send(()).unwrap();
        });
        end.recv_timeout(Duration::from_secs(20)).expect("the icon stays for ever");
    }
}
