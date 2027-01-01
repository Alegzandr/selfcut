//! From the command line to a running Companion, or to one of the errands.

use std::ffi::OsString;
use std::process::ExitCode;
use std::time::Duration;

use hyper::Method;
use serde_json::json;

use crate::app::{App, Exit};
use crate::client::Client;
use crate::config::{self, Command, Config, HELP, VERSION};
use crate::instance::{Instance, Lock};
use crate::trial::{self, Start};
use crate::update::{self, Source};
use crate::{agent, install, instance, log, outputs, platform, scratch, server, util, web};

pub fn run(args: impl IntoIterator<Item = OsString>) -> ExitCode {
    let (config, command) = match Config::from_args(args) {
        Ok(parsed) => parsed,
        Err(message) => {
            platform::attach_console();
            eprintln!("selfcut-companion: {message}\nTry `selfcut-companion help`.");
            return ExitCode::from(2);
        }
    };
    match command {
        Command::Run { link } => return tray_app(config, link),
        // Its stdout is the protocol. Nothing else may ever write there.
        Command::Mcp => {
            platform::keep_stdio_private();
            return agent::mcp_stdio(&config);
        }
        _ => {
            platform::attach_console();
            // `install` starts the tray app, and who reads our output would
            // otherwise wait for that to end as well.
            platform::keep_stdio_private();
        }
    }
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(err) => return fail(&err),
    };
    runtime.block_on(async {
        match command {
            Command::Install => match install_and_start(&config).await {
                Ok(()) => say("SelfCut Companion is installed and running."),
                Err(err) => fail(&err),
            },
            Command::Uninstall => match install::uninstall(&config).await {
                Ok(kept) => {
                    let mut text =
                        "SelfCut Companion is removed. Projects and renders are untouched."
                            .to_owned();
                    if let Some(folder) = kept {
                        text +=
                            "\nCopies of projects from before an agent changed them are kept in ";
                        text += &folder.display().to_string();
                    }
                    say(&text)
                }
                Err(err) => fail(&err),
            },
            Command::Quit => {
                let was = install::stop_running(&config).await;
                say(if was { "Stopped." } else { "It was not running." })
            }
            Command::Update => update_now(&config).await,
            Command::Status => status(&config).await,
            Command::Doctor => doctor(&config).await,
            Command::Help => say(HELP.trim_end()),
            Command::Version => say(config::version()),
            Command::SelfTest => match self_test(&config).await {
                Ok(()) => say("It works."),
                Err(err) => fail(&err),
            },
            Command::Run { .. } | Command::Mcp => unreachable!("handled above"),
        }
    })
}

fn say(text: &str) -> ExitCode {
    println!("{text}");
    ExitCode::SUCCESS
}

fn fail(err: &dyn std::fmt::Display) -> ExitCode {
    log!("{err}");
    eprintln!("selfcut-companion: {err}");
    ExitCode::FAILURE
}

fn runtime() -> std::io::Result<tokio::runtime::Runtime> {
    // It moves bytes between sockets, files and ffmpeg. The work is elsewhere.
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(std::thread::available_parallelism().map_or(2, |n| n.get().clamp(2, 4)))
        .enable_all()
        .build()
}

// ---------------------------------------------------------------------------
// The app itself

fn tray_app(mut config: Config, link: Option<String>) -> ExitCode {
    if let Err(err) = util::private_dir(&config.state_dir) {
        return fail(&format!("{}: {err}", config.state_dir.display()));
    }
    log::init(&config.state_dir);
    let installed = install::is_installed();
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(err) => return fail(&err),
    };
    let started = runtime.block_on(async {
        if link.is_some() {
            install::repair(&config);
        } else if install::settle(&config).await {
            return Ok(None);
        }
        let Some(lock) = only_one(&config, link.as_deref()).await? else { return Ok(None) };
        if installed && trial::start(&config.state_dir) == Start::Failed {
            match trial::take_back(&config.state_dir) {
                Ok(()) => {
                    drop(lock);
                    install::launch(&config).map_err(|err| err.to_string())?;
                    return Ok(None);
                }
                // Nothing to go back to. This one then has to do.
                Err(err) => {
                    log!("not back to the version before: {err}");
                    trial::end(&config.state_dir);
                }
            }
        }
        #[cfg(debug_assertions)]
        crate::rehearsal::at("start");
        scratch::purge(&config.state_dir);
        tokio::spawn(outputs::purge(&config.state_dir).purge_again());
        let listener = server::bind(&config.ports).await.map_err(|err| {
            let ports: Vec<_> = config.ports.iter().map(u16::to_string).collect();
            format!("no free port among {}: {err}", ports.join(", "))
        })?;
        config.port = listener.local_addr().map_err(|err| err.to_string())?.port();
        let app = App::new(config);
        if let Some(link) = &link
            && let Err(err) = app.open_link(link)
        {
            log!("link refused: {}", err.code);
        }
        // Before anyone can know of this process and ask it to end.
        let asked = platform::asked_to_stop();
        // Served before it is announced: who finds the file finds a server.
        tokio::spawn(server::serve(app.clone(), listener));
        let instance = Instance {
            port: app.config.port,
            secret: app.secret.clone(),
            version: config::version().into(),
            pid: std::process::id(),
        };
        lock.publish(&instance).map_err(|err| err.to_string())?;
        log!("version {} on port {}", config::version(), app.config.port);
        Ok::<_, String>(Some((app, lock, asked)))
    });
    let (app, lock, asked_to_stop) = match started {
        Ok(Some(started)) => started,
        // Handed over to the one that runs, or to the installed copy.
        Ok(None) => return ExitCode::SUCCESS,
        Err(err) => return fail(&err),
    };

    runtime.spawn(app.clone().housekeeping());
    // A server without an icon was started by someone who wants it to stay.
    if app.config.tray {
        if app.config.for_editor {
            app.visit.expect();
        }
        runtime.spawn(app.clone().leave_with_the_editor());
    }
    if installed {
        let config = app.config.clone();
        runtime.spawn(async move {
            tokio::time::sleep(config::patience(trial::LASTS)).await;
            // By now the version before, which ran from one of them, has ended.
            install::remove_leftovers();
            if Client::find(&config).await.is_some() {
                trial::end_of_own(&config.state_dir);
            }
        });
        if let Some(source) = Source::of_this_build() {
            runtime.spawn(app.updates.clone().run(app.clone(), source));
        }
    }
    let asked = app.clone();
    runtime.spawn(async move {
        asked_to_stop.await;
        asked.exit(Exit::Quit);
    });

    if app.config.tray {
        #[cfg(target_os = "linux")]
        runtime.spawn(crate::tray::show(app.clone()));
        #[cfg(any(windows, target_os = "macos"))]
        crate::tray::run(&app, runtime.handle());
    }
    let how = runtime.block_on(app.exiting());
    log!("ending: {how:?}");
    runtime.block_on(async {
        // The browser is the one thing that must not be left behind.
        let _ = tokio::time::timeout(Duration::from_secs(10), app.engine.shutdown()).await;
        app.encodes.abort_all().await;
    });
    let mut config = app.config.clone();
    config.for_editor = app.visit.is_on();
    // Not waiting for connections that are still open: they are what ends. The
    // port goes with them, for the next one to have the same.
    runtime.shutdown_timeout(Duration::from_millis(500));
    // A restart puts another version on trial, which is not over. Any other end
    // is one it was asked for, so it did work.
    if installed && how == Exit::Quit {
        trial::end_of_own(&config.state_dir);
    }
    drop(lock);
    if how == Exit::Restart {
        if let Err(err) = install::launch(&config) {
            log!("restart failed: {err}");
        }
        if let Ok(runtime) = self::runtime() {
            runtime.block_on(trial::watch(&config));
        }
    }
    ExitCode::SUCCESS
}

/// The lock, or `None` once the Companion that has it was given our link. One
/// that is just ending, or just starting, is waited for.
async fn only_one(config: &Config, link: Option<&str>) -> Result<Option<Lock>, String> {
    for _ in 0..100 {
        match instance::acquire(&config.state_dir) {
            Ok(Some(lock)) => return Ok(Some(lock)),
            Ok(None) => {}
            Err(err) => return Err(format!("{}: {err}", config.state_dir.display())),
        }
        if let Some(client) = Client::find(config).await {
            let url = link.unwrap_or("selfcut://launch");
            match client.post("/v1/control/link", &json!({ "url": url })).await {
                Ok(_) => return Ok(None),
                // Gone between the two: its place is ours now.
                Err(err) if matches!(&*err.code, "unreachable" | "connection_lost") => {}
                Err(err) => return Err(err.message),
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("another Companion holds the lock but does not answer".into())
}

// ---------------------------------------------------------------------------
// Errands

async fn install_and_start(config: &Config) -> Result<(), String> {
    install::install(config).await.map_err(|err| err.to_string())?;
    install::launch(config).map_err(|err| err.to_string())?;
    // Whoever reads that it runs may act on it at once.
    Client::find_started(config).await.map(drop).map_err(|err| err.message)
}

async fn update_now(config: &Config) -> ExitCode {
    if !install::is_installed() {
        return fail(&"only the installed copy updates itself. Run `install` first.");
    }
    if let Err(err) = util::private_dir(&config.state_dir) {
        return fail(&err);
    }
    let state_dir = config.state_dir.clone();
    let source = Source::of_this_build().unwrap_or_else(Source::github);
    let applied = tokio::task::spawn_blocking(move || update::apply(&source, &state_dir)).await;
    match applied {
        Ok(Ok(None)) => say(&format!("{VERSION} is the latest version.")),
        Ok(Ok(Some(version))) => {
            say(&format!("{version} is installed. It is used from the next start."))
        }
        Ok(Err(err)) => fail(&err.message),
        Err(err) => fail(&err),
    }
}

/// What the version before asks of a new one: that it serves, answers, and has
/// the editor in it. On any free port, with a state of its own, beside whatever
/// is running.
async fn self_test(config: &Config) -> Result<(), String> {
    #[cfg(debug_assertions)]
    crate::rehearsal::at("test");
    let scratch = scratch::Scratch::new(&config.state_dir).map_err(|err| err.to_string())?;
    let mut config = Config::isolated(scratch.path());
    util::private_dir(&config.state_dir).map_err(|err| err.to_string())?;
    let listener = server::bind(&config.ports).await.map_err(|err| err.to_string())?;
    config.port = listener.local_addr().map_err(|err| err.to_string())?.port();
    let app = App::new(config);
    let client = Client::of(&app);
    tokio::spawn(server::serve(app, listener));
    let hello = client.get("/v1/hello").await.map_err(|err| err.message)?;
    if hello["app"] != "selfcut-companion" {
        return Err("it does not say hello".into());
    }
    client.get("/v1/agent/tools").await.map_err(|err| err.message)?;
    // A debug build may well be made without it.
    if web::is_embedded() || !cfg!(debug_assertions) {
        let page = client.bytes(Method::GET, "/app/", None).await.map_err(|err| err.message)?;
        if !String::from_utf8_lossy(&page).contains("<script") {
            return Err("the editor is missing".into());
        }
    }
    Ok(())
}

async fn status(config: &Config) -> ExitCode {
    let Some(client) = Client::find(config).await else {
        println!("The Companion is not running.");
        return ExitCode::FAILURE;
    };
    match client.get("/v1/status").await {
        Ok(status) => say(&format!("{status:#}")),
        Err(err) => fail(&err.message),
    }
}

/// Everything that can be missing, in one place. Changes nothing.
async fn doctor(config: &Config) -> ExitCode {
    let app = App::new(config.clone());
    let line = |name: &str, value: String| println!("{name:<10} {value}");
    line("version", format!("{VERSION} ({})", env!("SELFCUT_TARGET")));
    let running = match Client::find(config).await {
        Some(client) => format!("yes, {}", client.version),
        None => "no".into(),
    };
    line("running", running);
    let installed = match install::installed_exe() {
        Some(exe) if exe.is_file() => exe.display().to_string(),
        _ => "no".into(),
    };
    line("installed", installed);
    let editor = match (&config.app_url, web::is_embedded()) {
        (Some(url), _) => url.clone(),
        (None, true) => "embedded".into(),
        (None, false) => "missing from this build: agents need an open tab".into(),
    };
    line("editor", editor);
    let browser = match app.engine.browser() {
        Some(browser) => browser.display().to_string(),
        None => "none found: agents need an open tab".into(),
    };
    line("browser", browser);
    match app.ffmpeg.require().await {
        Ok(found) => {
            line("ffmpeg", format!("{} ({})", found.path.display(), found.version));
            let formats = app.ffmpeg.formats().await;
            let names: Vec<_> = formats
                .iter()
                .map(|format| match serde_json::to_value(format.id) {
                    Ok(id) => format!("{} ({})", id.as_str().unwrap_or_default(), format.encoder),
                    Err(_) => format.encoder.to_owned(),
                })
                .collect();
            line("formats", names.join(", "));
        }
        Err(err) => line("ffmpeg", err.message),
    }
    line("projects", config.projects_dir.display().to_string());
    line("renders", config.renders_dir.display().to_string());
    for root in app.files.roots() {
        line("agents use", root.display().to_string());
    }
    line("log", log::path(&config.state_dir).display().to_string());
    ExitCode::SUCCESS
}
