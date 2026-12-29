//! What the command line and the environment decide, resolved once at start.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PROTOCOL: u32 = 1;

/// The page the Companion belongs to, and the one browsers may call it from.
pub const EDITOR_ORIGIN: &str = "https://selfcut.alegzandr.com";

/// The hosted editor's CSP lists these three, so there is no fourth to try.
pub const PORTS: [u16; 3] = [47811, 47812, 47813];

#[derive(Debug, Clone)]
pub struct Config {
    /// Port the server listens on. 0 until it is bound.
    pub port: u16,
    pub ports: Vec<u16>,
    /// Private state: credentials, logs, remembered locations of sources.
    pub state_dir: PathBuf,
    /// Default home of the `.selfcut` files agents create. Created lazily.
    pub projects_dir: PathBuf,
    /// Default destination of renders. Created lazily.
    pub renders_dir: PathBuf,
    /// What `~` means to an agent.
    pub home: Option<PathBuf>,
    /// Folders agents may use.
    pub roots: Vec<PathBuf>,
    /// Origins allowed besides the hosted editor and the Companion itself.
    pub allow_origins: Vec<String>,
    /// Where the engine page is loaded from instead of the embedded copy: a
    /// dev server, for working on the editor.
    pub app_url: Option<String>,
    pub ffmpeg: Option<PathBuf>,
    pub browser: Option<PathBuf>,
    /// Extra switches for the engine's browser, from the environment only.
    pub browser_args: Vec<String>,
    pub tray: bool,
    pub install: bool,
    /// Started again, after an update, while it was there for the editor. It
    /// still closes with it.
    pub for_editor: bool,
    pub engine_idle: Duration,
    /// How long `/v1/pair` waits for the link carrying the same code.
    pub pair_wait: Duration,
    /// How long a conversion may go without getting any further.
    pub convert_stall: Duration,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Run {
        link: Option<String>,
    },
    Mcp,
    Install,
    Uninstall,
    Status,
    Doctor,
    Update,
    Quit,
    /// Asked of a new version before it takes the place of another.
    SelfTest,
    Version,
    Help,
}

pub const HELP: &str = "\
SelfCut Companion: native exports, file access and AI agents for the SelfCut editor.

Usage: selfcut-companion [options] [command | selfcut://link]

Without a command it runs in the notification area.

Commands:
  mcp          MCP server on stdin and stdout, for an AI agent to start
  install      copy to the per-user application folder, register selfcut:// links
  uninstall    remove all of that; projects and renders stay
  status       what the running Companion is connected to
  doctor       check ffmpeg, the browser and the folders
  update       look for a new version now
  quit         stop the running Companion
  version

Options:
  --root <folder>          let agents use this folder instead of the home (repeatable)
  --ffmpeg <path>          ffmpeg to use (or SELFCUT_FFMPEG)
  --browser <path>         Chrome, Edge or Chromium to use (or SELFCUT_BROWSER)
  --no-tray                run the server alone
  --no-install             run from here without installing
  --allow-origin <origin>  development: accept this origin like the hosted editor
  --app-url <url>          development: load the engine page from this editor
";

impl Config {
    /// Read the command line. Errors are for the person who typed it.
    pub fn from_args(args: impl IntoIterator<Item = OsString>) -> Result<(Self, Command), String> {
        let env = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
        let home = std::env::home_dir().filter(|home| home.is_absolute());
        let mut config = Self {
            port: 0,
            ports: PORTS.to_vec(),
            state_dir: PathBuf::new(),
            projects_dir: PathBuf::new(),
            renders_dir: PathBuf::new(),
            roots: Vec::new(),
            allow_origins: Vec::new(),
            app_url: None,
            ffmpeg: env("SELFCUT_FFMPEG").map(PathBuf::from),
            browser: env("SELFCUT_BROWSER").map(PathBuf::from),
            browser_args: env("SELFCUT_BROWSER_ARGS")
                .map(|args| args.to_string_lossy().split_whitespace().map(str::to_owned).collect())
                .unwrap_or_default(),
            tray: true,
            install: true,
            for_editor: false,
            engine_idle: Duration::from_secs(5 * 60),
            pair_wait: Duration::from_secs(20),
            convert_stall: Duration::from_secs(2 * 60),
            home,
        };
        let mut command = None;
        // The system hands us links that any page wrote. Whatever else comes
        // with one was not put there by the person at the keyboard.
        let args: Vec<OsString> = args.into_iter().collect();
        if args.len() > 1 && args.iter().any(|arg| is_link(&arg.to_string_lossy())) {
            return Err("a selfcut:// link comes alone, without options or commands".into());
        }
        let mut args = args.into_iter();
        while let Some(arg) = args.next() {
            let text = arg.to_str().ok_or("an argument is not valid Unicode")?.to_owned();
            let mut value = || args.next().ok_or(format!("{text} needs a value"));
            match text.as_str() {
                "--root" => config.roots.push(absolute(value()?)?),
                "--ffmpeg" => config.ffmpeg = Some(absolute(value()?)?),
                "--browser" => config.browser = Some(absolute(value()?)?),
                "--no-tray" => config.tray = false,
                "--no-install" => config.install = false,
                "--for-editor" => config.for_editor = true,
                "--allow-origin" => config.allow_origins.push(origin(&string(value()?)?)?),
                "--app-url" => {
                    let url = string(value()?)?;
                    config.allow_origins.push(origin(&url)?);
                    config.app_url = Some(url);
                }
                // The editor only knows the three ports; this one is for tests.
                "--port" => {
                    let port = string(value()?)?.parse().map_err(|_| "--port needs a number")?;
                    config.ports = vec![port];
                }
                "--help" | "-h" => command = Some(Command::Help),
                "--version" | "-V" => command = Some(Command::Version),
                _ if command.is_some() || text.starts_with('-') => {
                    return Err(format!("unexpected argument: {text}"));
                }
                "mcp" => command = Some(Command::Mcp),
                "install" => command = Some(Command::Install),
                "uninstall" => command = Some(Command::Uninstall),
                "status" => command = Some(Command::Status),
                "doctor" => command = Some(Command::Doctor),
                "update" => command = Some(Command::Update),
                "self-test" => command = Some(Command::SelfTest),
                "quit" => command = Some(Command::Quit),
                "version" => command = Some(Command::Version),
                "help" => command = Some(Command::Help),
                link if is_link(link) => command = Some(Command::Run { link: Some(text) }),
                _ => return Err(format!("unknown command: {text}")),
            }
        }

        config.state_dir = match env("SELFCUT_STATE_DIR") {
            Some(dir) => absolute(dir)?,
            None => state_dir(config.home.as_deref()).ok_or("no home folder to keep state in")?,
        };
        let folder = match env("SELFCUT_FOLDER") {
            Some(dir) => Some(absolute(dir)?),
            None => videos_dir(config.home.as_deref()).map(|videos| videos.join("SelfCut")),
        };
        let custom = !config.roots.is_empty();
        if !custom {
            config.roots.extend(config.home.clone());
        }
        // The default folders are where agents work without being told a path,
        // so they are always inside a root: a Videos library kept on another
        // drive becomes one, and `--root` brings them with it.
        let folder = match folder {
            Some(folder) if config.roots.iter().any(|root| folder.starts_with(root)) => folder,
            Some(folder) if !custom => {
                config.roots.push(folder.clone());
                folder
            }
            _ => config.roots.first().ok_or("no home folder; pass --root")?.join("SelfCut"),
        };
        config.projects_dir = folder.join("Projects");
        config.renders_dir = folder.join("Renders");
        Ok((config, command.unwrap_or(Command::Run { link: None })))
    }

    /// What a process started on behalf of this one needs to behave the same.
    pub fn to_args(&self) -> Vec<OsString> {
        let mut args: Vec<OsString> = Vec::new();
        let mut pair = |name: &str, value: &dyn AsRef<std::ffi::OsStr>| {
            args.push(name.into());
            args.push(value.as_ref().to_owned());
        };
        if !self.has_default_roots() {
            self.roots.iter().for_each(|root| pair("--root", root));
        }
        if let Some(ffmpeg) = &self.ffmpeg {
            pair("--ffmpeg", ffmpeg);
        }
        if let Some(browser) = &self.browser {
            pair("--browser", browser);
        }
        if let Some(url) = &self.app_url {
            pair("--app-url", url);
        }
        for origin in &self.allow_origins {
            pair("--allow-origin", origin);
        }
        if self.ports != PORTS {
            self.ports.iter().for_each(|port| pair("--port", &port.to_string()));
        }
        if !self.tray {
            args.push("--no-tray".into());
        }
        if !self.install {
            args.push("--no-install".into());
        }
        if self.for_editor {
            args.push("--for-editor".into());
        }
        args
    }

    /// The home, and the default folders where those are not in it.
    fn has_default_roots(&self) -> bool {
        match self.roots.as_slice() {
            [home] => self.home.as_ref() == Some(home),
            [home, folder] => {
                self.home.as_ref() == Some(home) && self.projects_dir.parent() == Some(folder)
            }
            _ => false,
        }
    }

    /// Everything under one directory, on any free port. For tests.
    pub fn isolated(dir: &Path) -> Self {
        Self {
            port: 0,
            ports: vec![0],
            state_dir: dir.join(".state"),
            projects_dir: dir.join("SelfCut").join("Projects"),
            renders_dir: dir.join("SelfCut").join("Renders"),
            home: Some(dir.to_owned()),
            roots: vec![dir.to_owned()],
            allow_origins: Vec::new(),
            app_url: None,
            ffmpeg: std::env::var_os("SELFCUT_FFMPEG").map(PathBuf::from),
            browser: std::env::var_os("SELFCUT_BROWSER").map(PathBuf::from),
            browser_args: Vec::new(),
            tray: false,
            install: false,
            for_editor: false,
            engine_idle: Duration::from_secs(5 * 60),
            pair_wait: Duration::from_millis(300),
            convert_stall: Duration::from_secs(2 * 60),
        }
    }

    /// The origins of the embedded editor, once the port is known.
    pub fn own_origins(&self) -> [String; 2] {
        [format!("http://127.0.0.1:{}", self.port), format!("http://localhost:{}", self.port)]
    }

    /// The origin the engine page runs on.
    pub fn engine_origin(&self) -> String {
        match &self.app_url {
            Some(url) => origin(url).unwrap_or_default(),
            None => format!("http://127.0.0.1:{}", self.port),
        }
    }
}

/// The version this binary goes by, which in a test need not be the real one.
pub fn version() -> &'static str {
    #[cfg(debug_assertions)]
    return crate::rehearsal::version();
    #[cfg(not(debug_assertions))]
    VERSION
}

/// How long to wait for something, which in a test need not be as long.
pub fn patience(time: Duration) -> Duration {
    #[cfg(debug_assertions)]
    return crate::rehearsal::shorter(time);
    #[cfg(not(debug_assertions))]
    time
}

pub fn is_link(text: &str) -> bool {
    text.get(..10).is_some_and(|scheme| scheme.eq_ignore_ascii_case("selfcut://"))
}

fn string(value: OsString) -> Result<String, String> {
    value.into_string().map_err(|_| "an argument is not valid Unicode".into())
}

/// Relative paths mean the folder it was typed in, which the tray app this may
/// be handed to does not share.
fn absolute(path: OsString) -> Result<PathBuf, String> {
    std::path::absolute(&path).map_err(|err| format!("{}: {err}", path.display()))
}

/// `scheme://host[:port]` of a URL, in the form browsers send it.
fn origin(url: &str) -> Result<String, String> {
    let bad = || format!("{url} is not an http(s) origin");
    let (scheme, rest) = url.split_once("://").ok_or_else(bad)?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if !matches!(scheme, "http" | "https") || host.is_empty() || host.contains(['@', '*', ' ']) {
        return Err(bad());
    }
    Ok(format!("{scheme}://{}", host.to_ascii_lowercase()))
}

fn state_dir(home: Option<&Path>) -> Option<PathBuf> {
    let env = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|p| p.is_absolute());
    if cfg!(windows) {
        let local = env("LOCALAPPDATA").or_else(|| Some(home?.join("AppData").join("Local")))?;
        Some(local.join("SelfCut Companion"))
    } else if cfg!(target_os = "macos") {
        Some(home?.join("Library/Application Support/SelfCut Companion"))
    } else {
        let state = env("XDG_STATE_HOME").or_else(|| Some(home?.join(".local/state")))?;
        Some(state.join("selfcut-companion"))
    }
}

/// The user's video folder, or their home when there is none.
fn videos_dir(home: Option<&Path>) -> Option<PathBuf> {
    let home = home?;
    let videos =
        if cfg!(target_os = "macos") { Some(home.join("Movies")) } else { system_videos(home) };
    Some(videos.filter(|dir| dir.is_dir()).unwrap_or_else(|| home.to_owned()))
}

#[cfg(windows)]
fn system_videos(_home: &Path) -> Option<PathBuf> {
    crate::platform::videos_folder()
}

#[cfg(unix)]
fn system_videos(home: &Path) -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".config"));
    let dirs = std::fs::read_to_string(config.join("user-dirs.dirs")).unwrap_or_default();
    Some(xdg_videos(&dirs, home).unwrap_or_else(|| home.join("Videos")))
}

/// `XDG_VIDEOS_DIR="$HOME/Vidéos"`, the only two forms the spec allows.
#[cfg(unix)]
fn xdg_videos(dirs: &str, home: &Path) -> Option<PathBuf> {
    let value = dirs.lines().find_map(|line| line.trim().strip_prefix("XDG_VIDEOS_DIR="))?;
    let value = value.trim().trim_matches('"');
    let path = match value.strip_prefix("$HOME") {
        Some(rest) => home.join(rest.trim_start_matches('/')),
        None => PathBuf::from(value),
    };
    path.is_absolute().then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<(Config, Command), String> {
        Config::from_args(args.iter().map(OsString::from))
    }

    #[test]
    fn commands_and_links() {
        assert_eq!(parse(&[]).unwrap().1, Command::Run { link: None });
        assert_eq!(parse(&["mcp"]).unwrap().1, Command::Mcp);
        let link = "selfcut://launch";
        assert_eq!(parse(&[link]).unwrap().1, Command::Run { link: Some(link.into()) });
        assert!(parse(&["nope"]).is_err());
        assert!(parse(&["mcp", "quit"]).is_err());
        assert!(parse(&["--root"]).is_err());
        assert!(parse(&["--surprise"]).is_err());
    }

    #[test]
    fn origins_are_normalized_and_checked() {
        let (config, _) = parse(&["--app-url", "http://LOCALHOST:5173/app/"]).unwrap();
        assert_eq!(config.allow_origins, ["http://localhost:5173"]);
        assert_eq!(config.engine_origin(), "http://localhost:5173");
        for bad in ["*", "null", "ftp://a", "https://", "https://*.example.com"] {
            assert!(parse(&["--allow-origin", bad]).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_custom_root_takes_the_default_folders_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_str().unwrap();
        let (config, _) = parse(&["--root", root, "--no-tray"]).unwrap();
        assert_eq!(config.roots, [dir.path()]);
        assert!(config.renders_dir.starts_with(dir.path()));
        // And survives being handed to another process.
        let (again, _) = Config::from_args(config.to_args()).unwrap();
        assert_eq!((again.roots, again.tray), (config.roots, false));
        let (again, _) = parse(&["--for-editor"]).unwrap();
        assert_eq!(again.to_args(), ["--for-editor"]);
    }

    #[test]
    fn every_root_is_handed_over_the_home_included() {
        let home = std::env::home_dir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let (home, other) = (home.to_str().unwrap(), other.path().to_str().unwrap());
        for roots in [vec![home, other], vec![other, home], vec![home]] {
            let args = roots.iter().flat_map(|root| ["--root", root]);
            let (config, _) = parse(&args.collect::<Vec<_>>()).unwrap();
            let (again, _) = Config::from_args(config.to_args()).unwrap();
            assert_eq!(again.roots, roots.iter().map(PathBuf::from).collect::<Vec<_>>());
        }
        let (default, _) = parse(&[]).unwrap();
        assert!(!default.to_args().contains(&"--root".into()));
    }

    #[test]
    fn a_link_comes_alone() {
        let link = "selfcut://launch";
        for args in [
            &[link, "--allow-origin", "https://evil.example"][..],
            &["--allow-origin", "https://evil.example", link],
            &["--ffmpeg", link],
            &[link, "--no-tray"],
            &[link, "quit"],
            &[link, link],
        ] {
            assert!(parse(args).unwrap_err().contains("alone"), "{args:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_video_folder_follows_the_desktop() {
        let home = Path::new("/home/u");
        assert_eq!(
            xdg_videos("# x\nXDG_VIDEOS_DIR=\"$HOME/Vidéos\"\n", home),
            Some("/home/u/Vidéos".into())
        );
        assert_eq!(xdg_videos("XDG_VIDEOS_DIR=\"/data/v\"", home), Some("/data/v".into()));
        assert_eq!(xdg_videos("XDG_MUSIC_DIR=\"/data/v\"", home), None);
    }
}
