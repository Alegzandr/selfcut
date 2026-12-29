//! A Companion on a free port, and a client that can say anything to it.
#![allow(dead_code)]

use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use selfcut_companion::app::App;
use selfcut_companion::config::{Config, EDITOR_ORIGIN};
use selfcut_companion::files::canonical;
use selfcut_companion::proof::{Key, encode};
use selfcut_companion::server;
use selfcut_companion::update::asset_name;
use selfcut_companion::util::{hex, random_token, sha256};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

pub struct Companion {
    pub app: App,
    pub dir: TempDir,
    pub port: u16,
}

pub struct Answer {
    pub status: u16,
    pub headers: hyper::HeaderMap,
    pub body: Bytes,
}

impl Answer {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }

    pub fn code(&self) -> String {
        self.json()["error"]["code"].as_str().unwrap_or_default().to_owned()
    }

    pub fn header(&self, name: &str) -> &str {
        self.headers.get(name).map(|value| value.to_str().unwrap()).unwrap_or_default()
    }
}

/// What a page sends along: who it is and what it was given.
#[derive(Clone)]
pub struct Page {
    pub origin: String,
    pub token: String,
}

pub async fn companion() -> Companion {
    companion_with(|_| {}).await
}

pub async fn companion_with(change: impl FnOnce(&mut Config)) -> Companion {
    let dir = tempfile::tempdir().unwrap();
    // Resolved, as the paths that come back are.
    let mut config = Config::isolated(&canonical(dir.path()).unwrap());
    change(&mut config);
    let listener = server::bind(&config.ports).await.unwrap();
    config.port = listener.local_addr().unwrap().port();
    let port = config.port;
    let app = App::new(config);
    tokio::spawn(server::serve(app.clone(), listener));
    Companion { app, dir, port }
}

impl Companion {
    pub fn path(&self, path: &str) -> std::path::PathBuf {
        canonical(self.dir.path()).unwrap().join(path)
    }

    pub async fn send(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: impl Into<Bytes>,
    ) -> Answer {
        send(self.port, method, path, headers, body).await
    }

    pub async fn page_send(
        &self,
        page: &Page,
        method: &str,
        path: &str,
        extra: &[(&str, &str)],
        body: impl Into<Bytes>,
    ) -> Answer {
        let bearer = format!("Bearer {}", page.token);
        let mut headers = vec![("origin", &*page.origin), ("authorization", &*bearer)];
        headers.extend(extra);
        self.send(method, path, &headers, body).await
    }

    pub async fn page_json(&self, page: &Page, method: &str, path: &str, body: Value) -> Answer {
        self.page_send(page, method, path, &[], body.to_string()).await
    }

    pub async fn agent(&self, method: &str, path: &str, body: Value) -> Answer {
        let bearer = format!("Bearer {}", self.app.secret);
        self.send(method, path, &[("authorization", &bearer)], body.to_string()).await
    }

    /// The whole ceremony, from the link to the token.
    pub async fn paired(&self) -> Page {
        let code = random_token();
        let link = json!({ "url": format!("selfcut://pair?code={code}") });
        assert_eq!(self.agent("POST", "/v1/control/link", link).await.status, 204);
        let body = self.asks_to_pair(&code).to_string();
        let answer = self.send("POST", "/v1/pair", &[("origin", EDITOR_ORIGIN)], body).await;
        assert_eq!(answer.status, 200, "{:?}", answer.body);
        let token = answer.json()["token"].as_str().unwrap().to_owned();
        Page { origin: EDITOR_ORIGIN.into(), token }
    }

    /// What a page that knows `code` posts here.
    pub fn asks_to_pair(&self, code: &str) -> Value {
        asks_to_pair(code, self.port)
    }

    pub async fn ticket(&self, page: &Page) -> String {
        let answer = self.page_json(page, "POST", "/v1/session", json!({})).await;
        answer.json()["ticket"].as_str().unwrap().to_owned()
    }

    pub async fn open_socket(
        &self,
        origin: &str,
        ticket: &str,
    ) -> Result<Socket, tokio_tungstenite::tungstenite::Error> {
        open_socket(self.port, origin, ticket).await
    }

    /// Connected, greeted, and past the first message it is sent.
    pub async fn session(&self, page: &Page) -> Socket {
        let ticket = self.ticket(page).await;
        self.greeted(page, &ticket).await
    }

    /// The same for one of several tabs, which says which it is.
    pub async fn session_of(&self, page: &Page, tab: &str) -> Socket {
        let named = [("x-session", tab)];
        let answer = self.page_send(page, "POST", "/v1/session", &named, "{}").await;
        self.greeted(page, answer.json()["ticket"].as_str().unwrap()).await
    }

    async fn greeted(&self, page: &Page, ticket: &str) -> Socket {
        let mut socket = self.open_socket(&page.origin, ticket).await.unwrap();
        socket.say(hello("tab")).await;
        assert_eq!(socket.hear().await["type"], "agents");
        socket
    }
}

/// What a page that knows `code` posts to the Companion on `port`.
fn asks_to_pair(code: &str, port: u16) -> Value {
    let (hash, nonce) = (sha256(code), random_token());
    let key = Key(&hash);
    let proof = encode(&key.pair_client(port, &nonce));
    json!({ "id": encode(&key.id()), "nonce": nonce, "proof": proof })
}

pub fn hello(role: &str) -> Value {
    json!({
        "type": "hello", "role": role, "protocol": 1, "appVersion": "9.9.9", "access": "edit",
        "project": { "id": "p", "name": "P", "durationMs": 1500.5, "clips": 2, "revision": 7 },
    })
}

pub struct Socket(tokio_tungstenite::WebSocketStream<TcpStream>);

impl Socket {
    pub async fn say(&mut self, message: Value) {
        self.0.send(Message::text(message.to_string())).await.unwrap();
    }

    pub async fn hear(&mut self) -> Value {
        match self.next().await {
            Some(Message::Text(text)) => serde_json::from_str(&text).unwrap(),
            other => panic!("expected a message, got {other:?}"),
        }
    }

    pub async fn closed(&mut self) -> Option<u16> {
        match self.next().await {
            Some(Message::Close(frame)) => frame.map(|frame| frame.code.into()),
            None => None,
            other => panic!("expected the end, got {other:?}"),
        }
    }

    async fn next(&mut self) -> Option<Message> {
        loop {
            let next = tokio::time::timeout(Duration::from_secs(10), self.0.next()).await;
            match next.expect("nothing came")? {
                Ok(Message::Ping(_) | Message::Pong(_)) => {}
                Ok(message) => return Some(message),
                Err(_) => return None,
            }
        }
    }
}

/// Wait for something that happens on its own time.
pub async fn eventually(what: &str, mut test: impl FnMut() -> bool) {
    for _ in 0..2000 {
        if test() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never happened: {what}");
}

pub fn files(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// Media to test with, out of ffmpeg's own generators.
pub fn ffmpeg(args: &[&str], output: &Path) {
    let status = Command::new(std::env::var("SELFCUT_FFMPEG").unwrap_or("ffmpeg".into()))
        .args(["-hide_banner", "-loglevel", "error", "-y"])
        .args(args)
        .arg(output)
        .status()
        .expect("these tests need ffmpeg");
    assert!(status.success());
}

/// The first video or audio stream of a file, as ffprobe describes it.
pub fn probe(path: &Path, stream: &str) -> Value {
    let output = Command::new("ffprobe")
        .args(["-v", "error", "-count_frames", "-of", "json", "-show_streams", "-show_format"])
        .args(["-select_streams", stream])
        .arg(path)
        .output()
        .expect("these tests need ffprobe");
    let mut found: Value = serde_json::from_slice(&output.stdout).unwrap();
    let mut described = found["streams"][0].take();
    described["container"] = found["format"]["format_name"].take();
    described
}

/// To any Companion, in this process or not.
pub async fn send(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: impl Into<Bytes>,
) -> Answer {
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.unwrap();
    tokio::spawn(connection);
    let mut request = hyper::Request::builder().method(method).uri(path);
    if !headers.iter().any(|(name, _)| *name == "host") {
        request = request.header("host", format!("127.0.0.1:{}", port));
    }
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let request = request.body(Full::new(body.into())).unwrap();
    let response = sender.send_request(request).await.unwrap();
    let (status, headers) = (response.status().as_u16(), response.headers().clone());
    let body = response.into_body().collect().await.unwrap().to_bytes();
    Answer { status, headers, body }
}

/// Pair with a Companion in another process. Returns the page's token.
pub async fn pair(port: u16, secret: &str) -> String {
    let code = random_token();
    let link = json!({ "url": format!("selfcut://pair?code={code}") }).to_string();
    let bearer = format!("Bearer {secret}");
    let answer = send(port, "POST", "/v1/control/link", &[("authorization", &bearer)], link).await;
    assert_eq!(answer.status, 204);
    let body = asks_to_pair(&code, port).to_string();
    let answer = send(port, "POST", "/v1/pair", &[("origin", EDITOR_ORIGIN)], body).await;
    answer.json()["token"].as_str().unwrap().to_owned()
}

async fn open_socket(
    port: u16,
    origin: &str,
    ticket: &str,
) -> Result<Socket, tokio_tungstenite::tungstenite::Error> {
    let mut request = format!("ws://127.0.0.1:{port}/v1/ws").into_client_request().unwrap();
    let headers = request.headers_mut();
    headers.insert("origin", origin.parse().unwrap());
    let protocols = format!("selfcut.v1, ticket.{ticket}");
    headers.insert("sec-websocket-protocol", protocols.parse().unwrap());
    let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let (socket, response) = tokio_tungstenite::client_async(request, stream).await?;
    assert_eq!(response.headers()["sec-websocket-protocol"], "selfcut.v1");
    Ok(Socket(socket))
}

/// A tab of the editor, open until this is dropped.
pub async fn connect_tab(port: u16, token: &str) -> Socket {
    let bearer = format!("Bearer {token}");
    let headers = [("origin", EDITOR_ORIGIN), ("authorization", &*bearer)];
    let answer = send(port, "POST", "/v1/session", &headers, "{}").await;
    let ticket = answer.json()["ticket"].as_str().unwrap().to_owned();
    let mut socket = open_socket(port, EDITOR_ORIGIN, &ticket).await.unwrap();
    socket.say(hello("tab")).await;
    assert_eq!(socket.hear().await["type"], "agents");
    socket
}

/// A file being sent for conversion, until this is dropped.
pub async fn begin_upload(port: u16, token: &str) -> TcpStream {
    use tokio::io::AsyncWriteExt;
    let mut raw = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let head = format!(
        "POST /v1/convert HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {EDITOR_ORIGIN}\r\n\
         Authorization: Bearer {token}\r\nContent-Length: 1000\r\n\r\nhalf"
    );
    raw.write_all(head.as_bytes()).await.unwrap();
    // For it to have been taken in.
    tokio::time::sleep(Duration::from_secs(1)).await;
    raw
}

/// An export that got its first frame.
pub async fn begin_encode(port: u16, token: &str) {
    let request = json!({
        "format": "prores422hq", "width": 64, "height": 48, "fps": 25,
        "frames": 100, "audio": false, "name": "My cut",
    });
    let bearer = format!("Bearer {token}");
    let headers = [("origin", EDITOR_ORIGIN), ("authorization", &*bearer)];
    let answer = send(port, "POST", "/v1/encode", &headers, request.to_string()).await;
    let id = answer.json()["id"].as_str().unwrap().to_owned();
    let url = format!("/v1/encode/{id}/frames?index=0");
    let answer = send(port, "POST", &url, &headers, vec![0; 64 * 48 * 4]).await;
    assert_eq!(answer.status, 204, "{:?}", answer.body);
}

/// GitHub, as far as an update is concerned.
pub struct Releases {
    pub base: String,
    published: Published,
}

/// The version and the binary of the one release there is.
type Published = Arc<Mutex<Option<(String, Vec<u8>)>>>;

impl Releases {
    pub fn start() -> Self {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let published = Published::default();
        let (known, at) = (published.clone(), base.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = [0; 4096];
                let read = stream.read(&mut request).unwrap_or_default();
                let release = known.lock().unwrap().clone();
                let list = request[..read].starts_with(b"GET /releases ");
                let body = match release {
                    Some((version, binary)) if list => json!([{
                        "tag_name": format!("companion-v{version}"),
                        "assets": [{
                            "name": asset_name(),
                            "size": binary.len(),
                            "digest": format!("sha256:{}", hex(&sha256(&binary))),
                            "browser_download_url": format!("{at}/dl/binary"),
                        }],
                    }])
                    .to_string()
                    .into_bytes(),
                    Some((_, binary)) => binary,
                    None => b"[]".to_vec(),
                };
                let head = "HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length";
                let _ = write!(stream, "{head}: {}\r\n\r\n", body.len());
                let _ = stream.write_all(&body);
            }
        });
        Self { base, published }
    }

    /// In place of whatever was there.
    pub fn publish(&self, version: &str, binary: Vec<u8>) {
        *self.published.lock().unwrap() = Some((version.to_owned(), binary));
    }
}
