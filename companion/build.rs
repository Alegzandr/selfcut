//! Packs what the binary carries: the web app and the tray icon.
//!
//! The web app is made by `scripts/companion/web.mjs` and is optional: without
//! it everything compiles, and the engine says what is missing when asked for.

use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::{env, fs, io};

fn main() -> io::Result<()> {
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("set by cargo"));
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=web");
    println!("cargo:rerun-if-changed=assets");
    println!("cargo:rerun-if-env-changed=SELFCUT_UPDATE_PUBKEY");
    println!("cargo:rustc-env=SELFCUT_TARGET={}", env::var("TARGET").expect("set by cargo"));
    web(Path::new("web"), &out)?;
    icon(Path::new("assets/tray.png"), &out)?;
    windows_resources();
    update_key();
    Ok(())
}

/// A build meant to require signatures must not quietly end up without a key.
fn update_key() {
    use base64::Engine as _;
    // Empty is how CI says that there is none.
    if let Some(key) = env::var("SELFCUT_UPDATE_PUBKEY").ok().filter(|key| !key.is_empty()) {
        let bytes = base64::engine::general_purpose::STANDARD.decode(key.trim());
        let valid = bytes.is_ok_and(|bytes| bytes.len() == 32);
        assert!(valid, "SELFCUT_UPDATE_PUBKEY is not 32 bytes in base64");
    }
}

/// One blob and a table into it. Text is stored compressed once, here, at a
/// level no server would spend time on; what does not shrink stays as it is.
fn web(folder: &Path, out: &Path) -> io::Result<()> {
    let mut files = Vec::new();
    walk(folder, &mut files)?;
    files.sort();
    let mut blob = Vec::new();
    let mut table = String::from("[\n");
    for file in files {
        println!("cargo:rerun-if-changed={}", file.display());
        let name = file.strip_prefix(folder).expect("walked from there");
        let name = name.to_str().expect("built names are ASCII").replace('\\', "/");
        let bytes = fs::read(&file)?;
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::best());
        encoder.write_all(&bytes)?;
        let packed = encoder.finish()?;
        let gzip = packed.len() * 10 < bytes.len() * 9;
        let start = blob.len();
        blob.extend_from_slice(if gzip { &packed } else { &bytes });
        let _ = writeln!(table, "    ({name:?}, {start}, {}, {gzip}),", blob.len());
    }
    table.push(']');
    fs::write(out.join("web.bin"), blob)?;
    fs::write(out.join("web.rs"), table)
}

fn walk(folder: &Path, files: &mut Vec<PathBuf>) -> io::Result<()> {
    if !folder.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(folder)? {
        let path = entry?.path();
        if path.is_dir() { walk(&path, files)? } else { files.push(path) }
    }
    Ok(())
}

/// Raw RGBA, which is what every tray wants, so that no decoder ships.
fn icon(png: &Path, out: &Path) -> io::Result<()> {
    let mut reader = png::Decoder::new(io::BufReader::new(fs::File::open(png)?)).read_info()?;
    let mut pixels = vec![0; reader.output_buffer_size().expect("a small image")];
    let info = reader.next_frame(&mut pixels)?;
    assert_eq!((info.color_type, info.bit_depth), (png::ColorType::Rgba, png::BitDepth::Eight));
    assert_eq!((info.width, info.height), (64, 64));
    fs::write(out.join("tray.rgba"), pixels)
}

/// The icon and the name browsers show when they ask to open a selfcut:// link.
/// Needs the SDK's resource compiler, so only a build on Windows gets them.
#[cfg(windows)]
fn windows_resources() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let mut resources = winresource::WindowsResource::new();
    resources
        .set_icon("assets/icon.ico")
        .set("FileDescription", "SelfCut Companion")
        .set("ProductName", "SelfCut Companion");
    if let Err(err) = resources.compile() {
        println!("cargo:warning=no icon in the executable: {err}");
    }
}

#[cfg(not(windows))]
fn windows_resources() {}
