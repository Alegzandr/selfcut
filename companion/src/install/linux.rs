use std::ffi::{OsStr, OsString};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::{copy_executable, run_quietly, sibling};
use crate::platform::spawn_detached;

const DESKTOP: &str = "selfcut-companion.desktop";
const ICON: &[u8] = include_bytes!("../../assets/icon.png");

pub fn executable(home: &Path) -> PathBuf {
    home.join(".local/bin/selfcut-companion")
}

/// What `put` replaces.
pub fn target(home: &Path) -> PathBuf {
    executable(home)
}

fn data(home: &Path) -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"))
}

fn desktop_file(home: &Path) -> PathBuf {
    data(home).join("applications").join(DESKTOP)
}

fn icon_file(home: &Path) -> PathBuf {
    data(home).join("icons/hicolor/256x256/apps/selfcut-companion.png")
}

pub fn start(exe: &Path, args: &[OsString]) -> io::Result<()> {
    spawn_detached(Command::new(exe).args(args))
}

pub fn put(new: &Path, home: &Path) -> io::Result<()> {
    let exe = executable(home);
    std::fs::create_dir_all(exe.parent().expect("has one"))?;
    let temp = sibling(&exe, "new");
    copy_executable(new, &temp)?;
    // The running program keeps the file it was started from.
    std::fs::rename(&temp, &exe).inspect_err(|_| {
        let _ = std::fs::remove_file(&temp);
    })
}

pub fn register(home: &Path) -> io::Result<()> {
    let desktop = desktop_file(home);
    let icon = icon_file(home);
    for file in [&desktop, &icon] {
        std::fs::create_dir_all(file.parent().expect("has one"))?;
    }
    std::fs::write(&icon, ICON)?;
    // Listed like any application, so that it can be started by hand as well.
    let entry = format!(
        "[Desktop Entry]\n\
         Type=Application\n\
         Name=SelfCut Companion\n\
         Comment=Native exports, local files and AI agents for the SelfCut editor\n\
         Exec={} %u\n\
         Icon=selfcut-companion\n\
         Terminal=false\n\
         Categories=AudioVideo;Video;\n\
         MimeType=x-scheme-handler/selfcut;\n",
        quote(&executable(home).to_string_lossy())
    );
    std::fs::write(&desktop, entry)?;
    let folder = desktop.parent().expect("has one");
    run_quietly("update-desktop-database", &[folder.as_os_str()]);
    let config = config_dir(home);
    // Without the folder, xdg-mime 1.2 writes nothing and reports success.
    std::fs::create_dir_all(&config)?;
    let args = ["default", DESKTOP, "x-scheme-handler/selfcut"].map(OsStr::new);
    if !run_quietly("xdg-mime", &args) {
        set_default(&config.join("mimeapps.list"))?;
    }
    Ok(())
}

/// The quoting of the Desktop Entry spec: a string inside a string. Only where
/// needed, since xdg-open looks for a program whose name has the quotes in it
/// on the desktops it has to open links for by itself.
fn quote(text: &str) -> String {
    if text.bytes().all(|c| c.is_ascii_alphanumeric() || b"/._-+@".contains(&c)) {
        return text.to_owned();
    }
    let mut quoted = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '`' | '$' => quoted.extend(['\\', '\\', c]),
            '\\' => quoted.push_str(r"\\\\"),
            '%' => quoted.push_str("%%"),
            _ => quoted.push(c),
        }
    }
    quoted + "\""
}

fn config_dir(home: &Path) -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
}

const HANDLER: &str = "x-scheme-handler/selfcut=";
const DEFAULTS: &str = "[Default Applications]";

/// What `xdg-mime default` does, on a system without xdg-utils.
fn set_default(list: &Path) -> io::Result<()> {
    let text = std::fs::read_to_string(list).unwrap_or_default();
    std::fs::write(list, with_default(&text))
}

fn with_default(text: &str) -> String {
    let mut lines: Vec<&str> =
        text.lines().filter(|line| !line.trim_start().starts_with(HANDLER)).collect();
    let ours = format!("{HANDLER}{DESKTOP}");
    let at = lines.iter().position(|line| line.trim() == DEFAULTS).unwrap_or_else(|| {
        lines.push(DEFAULTS);
        lines.len() - 1
    });
    lines.insert(at + 1, &ours);
    lines.join("\n") + "\n"
}

pub fn unregister(home: &Path) {
    let desktop = desktop_file(home);
    let _ = std::fs::remove_file(&desktop);
    let _ = std::fs::remove_file(icon_file(home));
    let list = config_dir(home).join("mimeapps.list");
    if let Ok(text) = std::fs::read_to_string(&list)
        && text.contains(DESKTOP)
    {
        let kept = text.lines().filter(|line| !line.trim_start().starts_with(HANDLER));
        let _ = std::fs::write(&list, kept.collect::<Vec<_>>().join("\n") + "\n");
    }
    if let Some(folder) = desktop.parent() {
        run_quietly("update-desktop-database", &[folder.as_os_str()]);
    }
}

pub fn remove(home: &Path) -> io::Result<()> {
    match std::fs::remove_file(executable(home)) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_quoted_for_a_desktop_entry() {
        assert_eq!(quote("/home/a/.local/bin/x-y"), "/home/a/.local/bin/x-y");
        assert_eq!(quote("/home/a b/x"), "\"/home/a b/x\"");
        assert_eq!(quote("/h/100%$"), r#""/h/100%%\\$""#);
    }

    #[test]
    fn the_list_of_defaults_keeps_everything_else() {
        let ours = "x-scheme-handler/selfcut=selfcut-companion.desktop";
        assert_eq!(with_default(""), format!("{DEFAULTS}\n{ours}\n"));
        let before = "[Added Associations]\na=b\n[Default Applications]\nc=d\n";
        let after = format!("[Added Associations]\na=b\n{DEFAULTS}\n{ours}\nc=d\n");
        assert_eq!(with_default(before), after);
        assert_eq!(with_default(&after), after);
    }
}
