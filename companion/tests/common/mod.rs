//! A Companion on a free port, and a client that can say anything to it.
#![allow(dead_code)]

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use bytes::Bytes;
use futures_util::{SinkExt, StreamExt};
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use selfcut_companion::app::App;
use selfcut_companion::config::{Config, EDITOR_ORIGIN};
use selfcut_companion::files::canonical;
use selfcut_companion::server;
use selfcut_companion::util::random_token;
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
        let stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
        let (mut sender, connection) =
            hyper::client::conn::http1::handshake(TokioIo::new(stream)).await.unwrap();
        tokio::spawn(connection);
        let mut request = hyper::Request::builder().method(method).uri(path);
        if !headers.iter().any(|(name, _)| *name == "host") {
            request = request.header("host", format!("127.0.0.1:{}", self.port));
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
        let body = json!({ "code": code }).to_string();
        let answer = self.send("POST", "/v1/pair", &[("origin", EDITOR_ORIGIN)], body).await;
        assert_eq!(answer.status, 200, "{:?}", answer.body);
        let token = answer.json()["token"].as_str().unwrap().to_owned();
        Page { origin: EDITOR_ORIGIN.into(), token }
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
        let mut request =
            format!("ws://127.0.0.1:{}/v1/ws", self.port).into_client_request().unwrap();
        let headers = request.headers_mut();
        headers.insert("origin", origin.parse().unwrap());
        let protocols = format!("selfcut.v1, ticket.{ticket}");
        headers.insert("sec-websocket-protocol", protocols.parse().unwrap());
        let stream = TcpStream::connect(("127.0.0.1", self.port)).await.unwrap();
        let (socket, response) = tokio_tungstenite::client_async(request, stream).await?;
        assert_eq!(response.headers()["sec-websocket-protocol"], "selfcut.v1");
        Ok(Socket(socket))
    }

    /// Connected, greeted, and past the first message it is sent.
    pub async fn session(&self, page: &Page) -> Socket {
        let ticket = self.ticket(page).await;
        let mut socket = self.open_socket(&page.origin, &ticket).await.unwrap();
        socket.say(hello("tab")).await;
        assert_eq!(socket.hear().await["type"], "agents");
        socket
    }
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
    for _ in 0..500 {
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
