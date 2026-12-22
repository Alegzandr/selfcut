//! An update from the release list to the file that runs next. Alone in its
//! file, because it takes this process to another home.
#![cfg(target_os = "linux")]

use std::io::{Read, Write};
use std::net::TcpListener;

use selfcut_companion::install;
use selfcut_companion::update::{self, Source, Version, asset_name};
use selfcut_companion::util::{hex, sha256};
use serde_json::json;

/// Answers every request by its path, as many times as it is asked.
fn serve(answer: impl Fn(&str) -> Vec<u8> + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut request = [0; 4096];
            let read = stream.read(&mut request).unwrap();
            let request = String::from_utf8_lossy(&request[..read]).into_owned();
            let body = answer(request.split(' ').nth(1).unwrap());
            let head = "HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length";
            write!(stream, "{head}: {}\r\n\r\n", body.len()).unwrap();
            let _ = stream.write_all(&body);
        }
    });
    base
}

fn source(tag: &'static str, binary: &'static [u8]) -> Source {
    let own = std::sync::Arc::new(std::sync::OnceLock::<String>::new());
    let known = own.clone();
    let base = serve(move |path| match path {
        "/releases" => json!([{ "tag_name": tag, "assets": [{
            "name": asset_name(),
            "size": binary.len(),
            "digest": format!("sha256:{}", hex(&sha256(binary))),
            "browser_download_url": format!("{}/dl/binary", known.get().unwrap()),
        }]}])
        .to_string()
        .into_bytes(),
        _ => binary.to_vec(),
    });
    own.set(base.clone()).unwrap();
    Source {
        releases: format!("{base}/releases"),
        downloads: format!("{base}/dl/"),
        key: None,
        https_only: false,
    }
}

#[test]
fn a_new_release_takes_the_place_of_the_installed_one() {
    let home = tempfile::tempdir().unwrap();
    // SAFETY: the only test of this process, and nothing else runs in it yet.
    unsafe { std::env::set_var("HOME", home.path()) };
    let state = home.path().join("state");
    let exe = install::installed_exe().unwrap();
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"the old one").unwrap();

    // A tenth of the usual patience, and no other effect here.
    // SAFETY: as above.
    unsafe { std::env::set_var("SELFCUT_REHEARSAL", "1") };

    // Anything that answers what it is asked will do, and a script does.
    let lying = source("companion-v99.0.0", b"#!/bin/sh\necho 98.0.0\n");
    let error = update::apply(&lying, &state).unwrap_err();
    assert!(error.message.contains("does not run"), "{}", error.message);
    assert_eq!(std::fs::read(&exe).unwrap(), b"the old one");

    // Says the right number, then does not work, or never says whether it does.
    for bad in [
        &b"#!/bin/sh\n[ $1 = version ] && echo 99.0.0\n"[..],
        b"#!/bin/sh\n[ $1 = version ] && echo 99.0.0 || exec sleep 60\n",
    ] {
        let error = update::apply(&source("companion-v99.0.0", bad), &state).unwrap_err();
        assert!(error.message.contains("its own test"), "{}", error.message);
        assert_eq!(std::fs::read(&exe).unwrap(), b"the old one");
    }
    let mute = source("companion-v99.0.0", b"#!/bin/sh\nexec sleep 60\n");
    let started = std::time::Instant::now();
    assert!(update::apply(&mute, &state).is_err());
    assert!(started.elapsed().as_secs() < 40);

    let good = source("companion-v99.0.0", b"#!/bin/sh\necho 99.0.0\n");
    let applied = update::apply(&good, &state).unwrap();
    assert_eq!(applied, Version::parse("99.0.0"));
    assert_eq!(install::version_of(&exe), applied);
    assert_eq!(std::fs::read_dir(exe.parent().unwrap()).unwrap().count(), 1);
    assert_eq!(std::fs::read_dir(state.join("tmp")).unwrap().count(), 0);
    // Kept, until the new one has run for a while.
    assert_eq!(std::fs::read(state.join("previous/selfcut-companion")).unwrap(), b"the old one");

    let old = source("companion-v0.0.1", b"#!/bin/sh\necho 0.0.1\n");
    assert_eq!(update::apply(&old, &state).unwrap(), None);
}
