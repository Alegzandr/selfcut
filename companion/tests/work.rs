//! Files in and out, native encodes, conversions: with the real ffmpeg.

mod common;

use std::time::Duration;

use common::{Companion, Page, companion, companion_with, eventually, ffmpeg, files, probe};
use serde_json::{Value, json};

#[tokio::test]
async fn media_is_served_whole_or_in_part() {
    let it = companion().await;
    let page = it.paired().await;
    let content: Vec<u8> = (0..1_000_000u32).map(|n| (n % 251) as u8).collect();
    let path = it.path("a.mp4");
    std::fs::write(&path, &content).unwrap();
    let item = it.app.media.register(&path).unwrap();
    let url = format!("/v1/media/{}", item.media_id);

    assert_eq!(it.send("GET", &url, &[], "").await.status, 401);
    assert_eq!(it.page_send(&page, "GET", "/v1/media/x", &[], "").await.status, 404);
    let whole = it.page_send(&page, "GET", &url, &[], "").await;
    assert_eq!((whole.status, whole.header("accept-ranges")), (200, "bytes"));
    assert!(whole.body == content);
    let part = it.page_send(&page, "GET", &url, &[("range", "bytes=300000-799999")], "").await;
    assert_eq!(part.status, 206);
    assert_eq!(part.header("content-range"), "bytes 300000-799999/1000000");
    assert_eq!(part.header("content-length"), "500000");
    assert!(part.body == content[300_000..800_000]);
    let tail = it.page_send(&page, "GET", &url, &[("range", "bytes=-10")], "").await;
    assert_eq!(tail.body, content[999_990..]);
    let beyond = it.page_send(&page, "GET", &url, &[("range", "bytes=1000000-")], "").await;
    assert_eq!((beyond.status, beyond.header("content-range")), (416, "bytes */1000000"));

    std::fs::write(&path, b"another film").unwrap();
    let changed = it.page_send(&page, "GET", &url, &[], "").await;
    assert_eq!((changed.status, &*changed.code()), (409, "media_changed"));
}

#[tokio::test]
async fn an_output_arrives_whole_or_not_at_all() {
    use tokio::io::AsyncWriteExt;
    let it = companion().await;
    let page = it.paired().await;
    let folder = it.path("out");
    let id = it.app.outputs.create(folder.join("cut.mp4"), false);
    let url = format!("/v1/outputs/{id}");

    // A page that is closed halfway through.
    let mut raw = tokio::net::TcpStream::connect(("127.0.0.1", it.port)).await.unwrap();
    let head = format!(
        "PUT {url} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nOrigin: {}\r\nAuthorization: Bearer {}\r\n\
         Content-Length: 1000\r\n\r\nhalf",
        it.port, page.origin, page.token
    );
    raw.write_all(head.as_bytes()).await.unwrap();
    eventually("a partial file", || files(&folder).len() == 1).await;
    assert!(files(&folder)[0].starts_with(".cut.mp4."));
    drop(raw);
    eventually("the partial file is removed", || files(&folder).is_empty()).await;

    let done = it.page_send(&page, "PUT", &url, &[], "the film").await;
    assert_eq!(done.status, 200, "{:?}", done.body);
    assert_eq!((&done.json()["name"], &done.json()["size"]), (&json!("cut.mp4"), &json!(8)));
    assert_eq!(it.app.outputs.finished(&id).unwrap().path, folder.join("cut.mp4"));
    let again = it.page_send(&page, "PUT", &url, &[], "other").await;
    assert_eq!(again.code(), "already_finished");
    assert_eq!(it.page_send(&page, "PUT", "/v1/outputs/nope", &[], "x").await.status, 404);

    // Only what the Companion wrote may be shown.
    let secret = it.path("private.mp4");
    std::fs::write(&secret, b"x").unwrap();
    let body = json!({ "path": secret });
    assert_eq!(it.page_json(&page, "POST", "/v1/reveal", body).await.status, 404);
}

struct Encode<'a> {
    it: &'a Companion,
    page: Page,
    id: String,
}

const W: usize = 64;
const H: usize = 48;
const FRAME: usize = W * H * 4;

/// A flat picture: one color is enough to check what becomes of it.
fn frames(count: usize, rgba: [u8; 4]) -> Vec<u8> {
    rgba.repeat(W * H * count)
}

impl<'a> Encode<'a> {
    fn request(format: &str, frames: usize) -> Value {
        json!({
            "format": format, "width": W, "height": H, "fps": 29.97,
            "frames": frames, "audio": false, "name": "My cut",
        })
    }

    async fn start(it: &'a Companion, request: Value) -> Encode<'a> {
        let page = it.paired().await;
        let answer = it.page_json(&page, "POST", "/v1/encode", request).await;
        assert_eq!(answer.status, 200, "{:?}", answer.body);
        let id = answer.json()["id"].as_str().unwrap().to_owned();
        Self { it, page, id }
    }

    async fn post(&self, index: usize, body: Vec<u8>) -> common::Answer {
        let url = format!("/v1/encode/{}/frames?index={index}", self.id);
        self.it.page_send(&self.page, "POST", &url, &[], body).await
    }

    async fn finish(&self) -> common::Answer {
        let url = format!("/v1/encode/{}/finish", self.id);
        self.it.page_send(&self.page, "POST", &url, &[], "").await
    }
}

fn wav(seconds: usize) -> Vec<u8> {
    let data = vec![0u8; 48_000 * 2 * 2 * seconds];
    let mut wav = b"RIFF".to_vec();
    wav.extend((36 + data.len() as u32).to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    wav.extend(48_000u32.to_le_bytes());
    wav.extend((48_000u32 * 4).to_le_bytes());
    wav.extend(b"\x04\0\x10\0data");
    wav.extend((data.len() as u32).to_le_bytes());
    wav.extend(data);
    wav
}

#[tokio::test]
async fn frames_become_prores_with_the_right_count_colors_and_sound() {
    let it = companion().await;
    let mut request = Encode::request("prores422hq", 30);
    request["audio"] = json!(true);
    let encode = Encode::start(&it, request).await;
    assert_eq!(encode.post(0, frames(1, [0; 4])).await.code(), "audio_missing");
    let url = format!("/v1/encode/{}/audio", encode.id);
    let sound = it.page_send(&encode.page, "PUT", &url, &[], wav(1)).await;
    assert_eq!(sound.status, 204, "{:?}", sound.body);

    // Two connections, so the second half can overtake the first.
    let red = [255, 0, 0, 255];
    let (late, early) = tokio::join!(encode.post(10, frames(20, red)), async {
        tokio::time::sleep(Duration::from_millis(100)).await;
        encode.post(0, frames(10, red)).await
    });
    assert_eq!((early.status, late.status), (204, 204), "{:?} {:?}", early.body, late.body);
    let done = encode.finish().await;
    assert_eq!(done.status, 200, "{:?}", done.body);
    let path = it.path("SelfCut/Renders/My cut.mov");
    assert_eq!(done.json()["path"], json!(path));
    assert_eq!(files(path.parent().unwrap()), ["My cut.mov"]);

    let video = probe(&path, "v:0");
    assert_eq!(video["codec_name"], "prores");
    assert_eq!(video["nb_read_frames"], "30");
    assert_eq!(video["r_frame_rate"], "30000/1001");
    assert_eq!((&video["width"], &video["height"]), (&json!(W), &json!(H)));
    for tag in ["color_space", "color_transfer", "color_primaries"] {
        assert_eq!(video[tag], "bt709", "{tag}");
    }
    assert_eq!(probe(&path, "a:0")["codec_name"], "pcm_s24le");

    // Pure red in BT.709 limited range is Y 63 of 255, Cb 102, Cr 240.
    let raw = it.path("pixel.yuv");
    let input = path.to_str().unwrap();
    ffmpeg(&["-i", input, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv422p10le"], &raw);
    let raw = std::fs::read(raw).unwrap();
    let sample = |at: usize| u16::from_le_bytes([raw[at * 2], raw[at * 2 + 1]]) / 4;
    let (y, cb, cr) = (sample(0), sample(W * H), sample(W * H * 3 / 2));
    assert!(y.abs_diff(63) <= 1 && cb.abs_diff(102) <= 1 && cr.abs_diff(240) <= 1, "{y} {cb} {cr}");
}

#[tokio::test]
async fn every_format_on_offer_encodes() {
    let it = companion().await;
    for format in it.app.ffmpeg.formats().await {
        let id = json!(format.id);
        let mut request = Encode::request(id.as_str().unwrap(), 5);
        // Not every encoder takes a picture as small as the other tests'.
        (request["width"], request["height"]) = (json!(320), json!(240));
        let encode = Encode::start(&it, request).await;
        let picture = [10, 200, 30, 128].repeat(320 * 240 * 5);
        assert_eq!(encode.post(0, picture).await.status, 204);
        let done = encode.finish().await;
        assert_eq!(done.status, 200, "{id}: {:?}", done.body);
        let path = done.json()["path"].as_str().unwrap().to_owned();
        assert!(path.ends_with(format.ext));
        let video = probe(path.as_ref(), "v:0");
        assert_eq!(video["nb_read_frames"], "5", "{id}");
        if id == "prores4444" {
            assert!(video["pix_fmt"].as_str().unwrap().starts_with("yuva444p1"), "{video}");
        }
    }
}

#[tokio::test]
async fn a_wrong_count_of_frames_never_makes_a_file() {
    let it = companion().await;
    let folder = it.path("SelfCut/Renders");
    let encode = Encode::start(&it, Encode::request("prores422hq", 3)).await;
    let black = [0, 0, 0, 255];
    assert_eq!(encode.post(0, vec![0; FRAME + 1]).await.code(), "wrong_frame_size");
    assert_eq!(encode.post(0, frames(4, black)).await.code(), "wrong_frame_size");
    assert_eq!(encode.post(0, frames(2, black)).await.status, 204);
    let twice = encode.post(0, frames(1, black)).await;
    assert_eq!((twice.status, &*twice.code()), (409, "frame_out_of_order"));
    assert_eq!(twice.json()["error"]["details"]["expected"], 2);
    assert_eq!(encode.finish().await.code(), "frames_missing");
    assert_eq!(encode.finish().await.status, 404);
    eventually("nothing is left", || files(&folder).is_empty()).await;

    let bad = |change: fn(&mut Value)| {
        let mut request = Encode::request("prores422hq", 3);
        change(&mut request);
        request
    };
    for request in [
        bad(|r| r["width"] = json!(63)),
        bad(|r| r["width"] = json!(1_000_000)),
        bad(|r| r["fps"] = json!(0)),
        bad(|r| r["frames"] = json!(0)),
        bad(|r| r["format"] = json!("gif")),
        bad(|r| r["name"] = Value::Null),
    ] {
        let answer = it.page_json(&encode.page, "POST", "/v1/encode", request.clone()).await;
        assert_eq!((answer.status, &*answer.code()), (400, "invalid_request"), "{request}");
    }
    if !it.app.ffmpeg.formats().await.iter().any(|format| json!(format.id) == "hevc_hw") {
        let hardware = Encode::request("hevc_hw", 3);
        let answer = it.page_json(&encode.page, "POST", "/v1/encode", hardware).await;
        assert_eq!(answer.code(), "format_unavailable");
    }
}

#[tokio::test]
async fn an_export_dies_with_its_page_and_when_told_to() {
    let it = companion().await;
    let folder = it.path("SelfCut/Renders");
    let encode = Encode::start(&it, Encode::request("prores422hq", 100)).await;
    encode.post(0, frames(10, [0; 4])).await;
    assert_eq!(files(&folder).len(), 1);
    let url = format!("/v1/encode/{}", encode.id);
    assert_eq!(it.page_send(&encode.page, "DELETE", &url, &[], "").await.status, 204);
    eventually("nothing is left", || files(&folder).is_empty()).await;
    assert_eq!(encode.post(10, frames(1, [0; 4])).await.status, 404);
    eventually("nothing is running", || !it.app.activity.is_busy()).await;

    // Closed in the middle of an export, without a word.
    let encode = Encode::start(&it, Encode::request("prores422hq", 100)).await;
    encode.post(0, frames(1, [0; 4])).await;
    let session = it.session(&encode.page).await;
    drop(session);
    eventually("nothing is left", || files(&folder).is_empty()).await;
}

#[tokio::test]
async fn an_agents_export_goes_where_it_said() {
    let it = companion().await;
    let path = it.path("Films/final.mov");
    let output = it.app.outputs.create(path.clone(), false);
    let mut request = Encode::request("prores4444", 2);
    request["outputId"] = json!(output);
    let encode = Encode::start(&it, request).await;
    assert_eq!(encode.post(0, frames(2, [9; 4])).await.status, 204);
    assert_eq!(encode.finish().await.status, 200);
    assert_eq!(it.app.outputs.finished(&output).unwrap().path, path);
    assert_eq!(files(path.parent().unwrap()), ["final.mov"]);
}

async fn convert(it: &Companion, page: &Page, id: &str) -> Value {
    let url = format!("/v1/convert/{id}");
    for _ in 0..600 {
        let status = it.page_send(page, "GET", &url, &[], "").await.json();
        if status["state"] != "running" {
            return status;
        }
        assert!(status["progress"].as_f64().unwrap() < 1.0);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the conversion never ended");
}

#[tokio::test]
async fn what_the_browser_cannot_read_becomes_mp4() {
    let it = companion().await;
    let page = it.paired().await;
    // MPEG-4 Part 2 and AC-3 in an AVI, with a name made to look like an option.
    let source = it.path("-vf R\u{e9}union.avi");
    let mut args = vec!["-f", "lavfi", "-i", "testsrc=s=320x240:r=25:d=2"];
    args.extend(["-f", "lavfi", "-i", "sine=d=2", "-c:v", "mpeg4", "-c:a", "ac3"]);
    ffmpeg(&args, &source);

    let body = std::fs::read(&source).unwrap();
    let name = [("x-file-name", "-vf%20R%C3%A9union.avi")];
    let answer = it.page_send(&page, "POST", "/v1/convert", &name, body).await;
    assert_eq!(answer.status, 200, "{:?}", answer.body);
    let id = answer.json()["id"].as_str().unwrap().to_owned();
    let status = convert(&it, &page, &id).await;
    assert_eq!(status["state"], "done", "{status}");
    assert_eq!(status["name"], "vf R\u{e9}union.mp4");
    let url = format!("/v1/convert/{id}/file");
    let file = it.page_send(&page, "GET", &url, &[], "").await;
    assert_eq!(json!(file.body.len()), status["size"]);
    let converted = it.path("converted.mp4");
    std::fs::write(&converted, &file.body).unwrap();
    let video = probe(&converted, "v:0");
    assert_eq!((&video["codec_name"], &video["r_frame_rate"]), (&json!("h264"), &json!("25/1")));
    assert_eq!((&video["width"], &video["nb_read_frames"]), (&json!(320), &json!("50")));
    assert_eq!(probe(&converted, "a:0")["codec_name"], "aac");
    // The index comes first, so that the browser can start anywhere.
    let find = |tag: &[u8]| file.body.windows(4).position(|bytes| bytes == tag).unwrap();
    assert!(find(b"moov") < find(b"mdat"));

    let url = format!("/v1/convert/{id}");
    assert_eq!(it.page_send(&page, "DELETE", &url, &[], "").await.status, 204);
    assert_eq!(it.page_send(&page, "GET", &url, &[], "").await.status, 404);
    eventually("nothing is left", || files(&it.path(".state/tmp")).is_empty()).await;

    // The same from the disk, where the source stays.
    let item = it.app.media.register(&source).unwrap();
    let url = format!("/v1/media/{}/convert", item.media_id);
    let answer = it.page_send(&page, "POST", &url, &[], "").await;
    let id = answer.json()["id"].as_str().unwrap().to_owned();
    assert_eq!(convert(&it, &page, &id).await["state"], "done");
    assert!(source.exists());
}

#[tokio::test]
async fn a_conversion_refuses_what_is_not_media_and_opens_no_address() {
    let it = companion().await;
    let page = it.paired().await;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let address = listener.local_addr().unwrap();
    let playlist = format!("#EXTM3U\n#EXTINF:1,\nhttp://{address}/a.ts\n#EXT-X-ENDLIST\n");
    for (name, body) in [("a.avi", b"not a film".to_vec()), ("b.m3u8", playlist.into_bytes())] {
        let headers = [("x-file-name", name)];
        let answer = it.page_send(&page, "POST", "/v1/convert", &headers, body).await;
        let id = answer.json()["id"].as_str().unwrap().to_owned();
        let status = convert(&it, &page, &id).await;
        assert_eq!(status["state"], "failed", "{name}");
    }
    assert!(listener.accept().is_err(), "ffmpeg opened a connection");
    let empty = it.page_send(&page, "POST", "/v1/convert", &[], "").await;
    assert_eq!(empty.code(), "empty_file");
}

#[tokio::test]
async fn without_ffmpeg_everything_else_goes_on() {
    let it = companion_with(|config| config.ffmpeg = Some("/nowhere/ffmpeg".into())).await;
    let page = it.paired().await;
    let status = it.page_send(&page, "GET", "/v1/status", &[], "").await.json();
    assert_eq!(
        (&status["ffmpeg"], &status["formats"]),
        (&json!({ "available": false }), &json!([]))
    );
    let request = Encode::request("prores422hq", 1);
    let answer = it.page_json(&page, "POST", "/v1/encode", request).await;
    assert_eq!((answer.status, &*answer.code()), (503, "ffmpeg_missing"));
    let answer = it.page_send(&page, "POST", "/v1/convert", &[], "x").await;
    assert_eq!(answer.code(), "ffmpeg_missing");
}

/// Every kind of file the editor and the agents take, with the encoders that
/// make a small one of it.
const KINDS: &[(&str, &str)] = &[
    ("mp4 m4v mov mkv ts mts m2ts", "-c:v mpeg4 -c:a aac"),
    ("3gp 3g2", "-c:v mpeg4 -c:a aac"),
    ("webm", "-c:v libvpx -c:a libopus"),
    ("avi", "-c:v mpeg4 -c:a mp2"),
    ("wmv asf", "-c:v wmv2 -c:a wmav2"),
    ("mpg mpeg vob", "-c:v mpeg2video -c:a mp2"),
    ("flv", "-c:v flv -c:a aac"),
    ("mxf", "-c:v mpeg2video -c:a pcm_s16le"),
    ("ogv", "-c:v libtheora -c:a libvorbis"),
    ("mp3 wav m4a flac ogg oga aac adts", "-vn"),
    ("opus mka weba", "-vn -c:a libopus"),
    ("png jpg jpeg bmp webp gif", "-an -frames:v 1"),
];

#[tokio::test]
async fn every_kind_of_file_we_take_converts() {
    let it = companion().await;
    let page = it.paired().await;
    for (kinds, how) in KINDS {
        for kind in kinds.split(' ') {
            let path = it.path(&format!("a.{kind}"));
            let mut args = "-f lavfi -i testsrc=s=320x240:r=25:d=1 -f lavfi -i sine=r=48000:d=1"
                .split(' ')
                .chain(how.split(' '))
                .collect::<Vec<_>>();
            match kind {
                "adts" => args.extend(["-f", "adts"]),
                "weba" => args.extend(["-f", "webm"]),
                _ => {}
            }
            ffmpeg(&args, &path);
            let item = it.app.media.register(&path).unwrap();
            let url = format!("/v1/media/{}/convert", item.media_id);
            let answer = it.page_send(&page, "POST", &url, &[], "").await;
            let id = answer.json()["id"].as_str().unwrap().to_owned();
            let status = convert(&it, &page, &id).await;
            assert_eq!(status["state"], "done", "{kind}: {status}");
        }
    }
}

#[tokio::test]
async fn a_manifest_dressed_as_a_film_reads_no_other_file() {
    let it = companion().await;
    let page = it.paired().await;
    let outside = tempfile::tempdir().unwrap();
    let secret = outside.path().join("secret.mp4");
    ffmpeg(&["-f", "lavfi", "-i", "testsrc=s=320x240:d=2", "-c:v", "libx264"], &secret);
    let segment = outside.path().join("secret.ts");
    ffmpeg(&["-i", secret.to_str().unwrap(), "-c", "copy"], &segment);
    let (secret, segment) = (secret.display(), segment.display());
    let dash = format!(
        r#"<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT2S"
 minBufferTime="PT1S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><Period duration="PT2S">
<AdaptationSet mimeType="video/mp4" contentType="video"><Representation id="0" bandwidth="100000"
 width="320" height="240" codecs="avc1.64000d"><BaseURL>file:{secret}</BaseURL></Representation>
</AdaptationSet></Period></MPD>"#
    );
    let hls =
        format!("#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nfile:{segment}\n#EXT-X-ENDLIST\n");
    // Next to it, which is as far as ffmpeg lets such a list go by itself.
    ffmpeg(&["-i", &secret.to_string(), "-c", "copy"], &it.path("next.mp4"));
    let concat = "ffconcat version 1.0\nfile next.mp4\n".to_owned();
    for (name, content) in [("dash", dash), ("hls", hls), ("concat", concat)] {
        let path = it.path(&format!("{name}.avi"));
        std::fs::write(&path, content).unwrap();
        let item = it.app.media.register(&path).unwrap();
        let url = format!("/v1/media/{}/convert", item.media_id);
        let answer = it.page_send(&page, "POST", &url, &[], "").await;
        let id = answer.json()["id"].as_str().unwrap().to_owned();
        assert_eq!(convert(&it, &page, &id).await["state"], "failed", "{name}");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_conversion_that_gets_nowhere_is_stopped() {
    use std::os::unix::fs::PermissionsExt;
    let real = std::env::var("SELFCUT_FFMPEG").unwrap_or("ffmpeg".into());
    let it = companion_with(|config| {
        // An ffmpeg that hangs on what is called a conversion, and only then.
        let fake = config.state_dir.with_file_name("ffmpeg");
        let script = format!(
            "#!/bin/sh\ncase \"$*\" in *-progress*converted.mp4) exec sleep 1000;; esac\nexec {real} \"$@\"\n"
        );
        std::fs::write(&fake, script).unwrap();
        std::fs::set_permissions(&fake, PermissionsExt::from_mode(0o755)).unwrap();
        config.ffmpeg = Some(fake);
        config.convert_stall = Duration::from_millis(500);
    })
    .await;
    let page = it.paired().await;
    let source = it.path("a.avi");
    ffmpeg(&["-f", "lavfi", "-i", "testsrc=s=320x240:d=1", "-c:v", "mpeg4"], &source);
    let item = it.app.media.register(&source).unwrap();
    let url = format!("/v1/media/{}/convert", item.media_id);
    let answer = it.page_send(&page, "POST", &url, &[], "").await;
    let status = convert(&it, &page, answer.json()["id"].as_str().unwrap()).await;
    assert_eq!(status["state"], "failed");
    assert!(status["error"].as_str().unwrap().contains("no longer getting"), "{status}");
    eventually("the next one gets its turn", || !it.app.activity.is_busy()).await;
}

#[tokio::test]
async fn a_closed_tab_takes_its_own_exports_with_it() {
    let it = companion().await;
    let page = it.paired().await;
    let start = async |tab: &str| {
        let mut request = Encode::request("prores422hq", 100);
        request["name"] = json!(tab);
        let named = [("x-session", tab)];
        let answer = it.page_send(&page, "POST", "/v1/encode", &named, request.to_string()).await;
        assert_eq!(answer.status, 200, "{:?}", answer.body);
        answer.json()["id"].as_str().unwrap().to_owned()
    };
    let closing = it.session_of(&page, "closing").await;
    let staying = it.session_of(&page, "staying").await;
    let (closed, stays) = (start("closing").await, start("staying").await);
    drop(closing);
    // Not at once: a connection that broke is given time to come back.
    tokio::time::sleep(Duration::from_secs(1)).await;
    let next = |id: &str| format!("/v1/encode/{id}/frames?index=0");
    let frame = || frames(1, [0; 4]);
    assert_eq!(it.page_send(&page, "POST", &next(&closed), &[], frame()).await.status, 204);
    let folder = it.path("SelfCut/Renders");
    eventually("the export of the closed tab ends", || files(&folder).len() == 1).await;
    assert_eq!(it.page_send(&page, "POST", &next(&closed), &[], frame()).await.status, 404);
    assert_eq!(it.page_send(&page, "POST", &next(&stays), &[], frame()).await.status, 204);

    // Back under the same name in time, it finds its export again.
    drop(staying);
    tokio::time::sleep(Duration::from_secs(2)).await;
    let _back = it.session_of(&page, "staying").await;
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(files(&folder).len(), 1);

    // Under the same name in another browser, it is not its export.
    let other = it.paired().await;
    let named = [("x-session", "staying")];
    let theirs = it.page_send(&other, "POST", &next(&stays), &named, frame()).await;
    assert_eq!(theirs.status, 404);
    let url = format!("/v1/encode/{stays}");
    assert_eq!(it.page_send(&other, "DELETE", &url, &named, "").await.status, 204);
    drop(it.session_of(&other, "staying").await);
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(files(&folder).len(), 1);
    let wrong = it.page_send(&page, "POST", "/v1/session", &[("x-session", "a b")], "").await;
    assert_eq!(wrong.code(), "invalid_request");
}
