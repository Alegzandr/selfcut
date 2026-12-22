//! From the command line to a running Companion, or to one of the errands.

use std::ffi::OsString;
use std::process::ExitCode;
use std::time::Duration;

use serde_json::json;

use crate::app::{App, Exit};
use crate::client::Client;
use crate::config::{Command, Config, HELP, VERSION};
use crate::instance::{Instance, Lock};
use crate::update::{self, Source};
use crate::{agent, install, instance, log, platform, scratch, server, util, web};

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
            Command::Install => match install::install(&config).await {
                Ok(()) => match install::launch(&config) {
                    Ok(()) => say("SelfCut Companion is installed and running."),
                    Err(err) => fail(&err),
                },
                Err(err) => fail(&err),
            },
            Command::Uninstall => match install::uninstall(&config).await {
                Ok(()) => say("SelfCut Companion is removed. Projects and renders are untouched."),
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
            Command::Version => say(VERSION),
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
    let runtime = match runtime() {
        Ok(runtime) => runtime,
        Err(err) => return fail(&err),
    };
    let started = runtime.block_on(async {
        if link.is_none() && install::settle(&config).await {
            return Ok(None);
        }
        let Some(lock) = only_one(&config, link.as_deref()).await? else { return Ok(None) };
        scratch::purge(&config.state_dir);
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
        // Served before it is announced: who finds the file finds a server.
        tokio::spawn(server::serve(app.clone(), listener));
        let instance = Instance {
            port: app.config.port,
            secret: app.secret.clone(),
            version: VERSION.into(),
            pid: std::process::id(),
        };
        lock.publish(&instance).map_err(|err| err.to_string())?;
        log!("version {VERSION} on port {}", app.config.port);
        Ok::<_, String>(Some((app, lock)))
    });
    let (app, lock) = match started {
        Ok(Some(started)) => started,
        // Handed over to the one that runs, or to the installed copy.
        Ok(None) => return ExitCode::SUCCESS,
        Err(err) => return fail(&err),
    };

    runtime.spawn(app.clone().housekeeping());
    if install::is_installed() && !cfg!(debug_assertions) {
        install::remove_leftovers();
        runtime.spawn(app.updates.clone().run(app.clone(), Source::github()));
    }
    let asked = app.clone();
    runtime.spawn(async move {
        platform::asked_to_stop().await;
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
    let config = app.config.clone();
    drop(lock);
    if how == Exit::Restart
        && let Err(err) = install::launch(&config)
    {
        log!("restart failed: {err}");
    }
    // Not waiting for connections that are still open: they are what ends.
    runtime.shutdown_timeout(Duration::from_millis(500));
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

async fn update_now(config: &Config) -> ExitCode {
    if !install::is_installed() {
        return fail(&"only the installed copy updates itself. Run `install` first.");
    }
    if let Err(err) = util::private_dir(&config.state_dir) {
        return fail(&err);
    }
    let state_dir = config.state_dir.clone();
    let applied =
        tokio::task::spawn_blocking(move || update::apply(&Source::github(), &state_dir)).await;
    match applied {
        Ok(Ok(None)) => say(&format!("{VERSION} is the latest version.")),
        Ok(Ok(Some(version))) => {
            say(&format!("{version} is installed. It is used from the next start."))
        }
        Ok(Err(err)) => fail(&err.message),
        Err(err) => fail(&err),
    }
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
