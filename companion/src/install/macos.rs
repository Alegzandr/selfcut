use std::ffi::{CString, OsStr, OsString};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::Command;

use super::{copy_executable, run_quietly, sibling};
use crate::config::VERSION;
use crate::platform::spawn_detached;

const APP: &str = "Applications/SelfCut Companion.app";
const ICON: &[u8] = include_bytes!("../../assets/icon.png");
const LSREGISTER: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/\
                          LaunchServices.framework/Support/lsregister";

/// Links only reach an application bundle, so the binary makes itself one.
/// `LSUIElement` keeps it out of the Dock.
const INFO: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.alegzandr.selfcut.companion</string>
  <key>CFBundleName</key><string>SelfCut Companion</string>
  <key>CFBundleDisplayName</key><string>SelfCut Companion</string>
  <key>CFBundleExecutable</key><string>selfcut-companion</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>@VERSION@</string>
  <key>CFBundleVersion</key><string>@VERSION@</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
  <key>CFBundleURLTypes</key>
  <array>
    <dict>
      <key>CFBundleURLName</key><string>com.alegzandr.selfcut.companion</string>
      <key>CFBundleURLSchemes</key><array><string>selfcut</string></array>
    </dict>
  </array>
</dict>
</plist>
"#;

/// What `put` replaces.
pub fn target(home: &Path) -> PathBuf {
    bundle(home)
}

fn bundle(home: &Path) -> PathBuf {
    home.join(APP)
}

pub fn executable(home: &Path) -> PathBuf {
    bundle(home).join("Contents/MacOS/selfcut-companion")
}

/// Through the system, which is what makes the running app the one links are
/// delivered to. `-n` because after an update the old one is still ending.
pub fn start(exe: &Path, args: &[OsString]) -> io::Result<()> {
    let bundle = exe.ancestors().nth(3).unwrap_or(exe);
    let mut open = Command::new("/usr/bin/open");
    open.args(["-g", "-n"]).arg(bundle).arg("--args").args(args);
    if open.status().is_ok_and(|status| status.success()) {
        return Ok(());
    }
    spawn_detached(Command::new(exe).args(args))
}

/// The whole bundle is made next to the current one and takes its place, so
/// there is never one with a new binary and an old description.
pub fn put(new: &Path, home: &Path) -> io::Result<()> {
    let app = bundle(home);
    std::fs::create_dir_all(app.parent().expect("has one"))?;
    let temp = sibling(&app, "new.app");
    let made = make(new, &temp).and_then(|()| swap(&temp, &app));
    if made.is_err() {
        let _ = std::fs::remove_dir_all(&temp);
    }
    made
}

/// The two change places in one step, so that a machine turned off in the
/// middle has one or the other.
fn swap(new: &Path, app: &Path) -> io::Result<()> {
    if !app.exists() {
        return std::fs::rename(new, app);
    }
    let path = |path: &Path| CString::new(path.as_os_str().as_bytes()).map_err(io::Error::other);
    let (from, to) = (path(new)?, path(app)?);
    // SAFETY: both strings are null-terminated and live through the call.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } != 0 {
        // Only APFS can, and it is what macOS has required for its own disk
        // since 10.15. A home on another disk is swapped in two steps.
        let old = sibling(app, "old");
        std::fs::rename(app, &old)?;
        std::fs::rename(new, app).inspect_err(|_| {
            let _ = std::fs::rename(&old, app);
        })?;
        std::fs::rename(&old, new)?;
    }
    // Now the one before. Where it does not go, it goes at the next start.
    let _ = std::fs::remove_dir_all(new);
    Ok(())
}

fn make(exe: &Path, app: &Path) -> io::Result<()> {
    let contents = app.join("Contents");
    std::fs::create_dir_all(contents.join("MacOS"))?;
    std::fs::create_dir_all(contents.join("Resources"))?;
    // An update comes with the version of the binary it is made from.
    let version = super::version_of(exe).map_or(VERSION.to_owned(), |found| found.to_string());
    std::fs::write(contents.join("Info.plist"), INFO.replace("@VERSION@", &version))?;
    std::fs::write(contents.join("Resources/icon.icns"), icns(ICON))?;
    copy_executable(exe, &contents.join("MacOS/selfcut-companion"))?;
    // Ad hoc: seals the bundle around a binary that was signed alone. A bundle
    // that is not sealed still runs, it only cannot be verified.
    let args = ["--force", "--sign", "-"].map(OsStr::new);
    run_quietly("/usr/bin/codesign", &[&args[..], &[app.as_os_str()]].concat());
    Ok(())
}

/// An .icns is a list of tagged pictures, and it takes PNG as it is.
fn icns(png_256: &[u8]) -> Vec<u8> {
    let entry = png_256.len() as u32 + 8;
    let mut file = Vec::with_capacity(png_256.len() + 16);
    file.extend_from_slice(b"icns");
    file.extend_from_slice(&(entry + 8).to_be_bytes());
    file.extend_from_slice(b"ic08");
    file.extend_from_slice(&entry.to_be_bytes());
    file.extend_from_slice(png_256);
    file
}

pub fn register(home: &Path) -> io::Result<()> {
    run_quietly(LSREGISTER, &[OsStr::new("-f"), bundle(home).as_os_str()]);
    Ok(())
}

pub fn unregister(home: &Path) {
    run_quietly(LSREGISTER, &[OsStr::new("-u"), bundle(home).as_os_str()]);
}

pub fn remove(home: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(bundle(home)) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => Err(err),
        _ => Ok(()),
    }
}
