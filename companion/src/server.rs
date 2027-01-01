//! The HTTP and WebSocket surface. The table in the contract, in order.
//!
//! Every request goes through `guard` first. It is what stands between the
//! machine and any web page the user happens to visit.

use std::io::SeekFrom;
use std::path::Path;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path as UrlPath, RawQuery, Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::middleware::{Next, from_fn_with_state};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post, put};
use futures_util::SinkExt;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use crate::agent::{self, AgentCall, AgentEvent};
use crate::app::{App, Exit};
use crate::auth::{Page, PairRequest, unauthorized};
use crate::config::{EDITOR_ORIGIN, PROTOCOL, VERSION};
use crate::encode::{EncodeRequest, blocking, interrupted, save};
use crate::error::{ApiError, Result};
use crate::hub::{FromPage, PageHello, Role, ToPage};
use crate::util::base_name;
use crate::{log, platform, web};

/// Everything that is not a file or frames.
const MAX_JSON: usize = 16 * 1024 * 1024;
/// A project with its history, or a page of previews in base64.
const MAX_MESSAGE: usize = 64 * 1024 * 1024;
const PING: Duration = Duration::from_secs(20);
/// A page answers pings even while it works, so two missed ones mean gone.
const SILENCE: Duration = Duration::from_secs(50);
/// A page whose connection broke is back within this. Its exports go on.
const GRACE: Duration = Duration::from_secs(5);
const CHUNK: usize = 256 * 1024;

pub async fn bind(ports: &[u16]) -> std::io::Result<TcpListener> {
    let mut last = std::io::Error::other("no port to listen on");
    for port in ports {
        match TcpListener::bind(("127.0.0.1", *port)).await {
            Ok(listener) => return Ok(listener),
            Err(err) => last = err,
        }
    }
    Err(last)
}

pub async fn serve(app: App, listener: TcpListener) -> std::io::Result<()> {
    axum::serve(listener, router(app)).await
}

pub fn router(app: App) -> Router {
    Router::new()
        .route("/v1/hello", get(hello))
        .route("/v1/pair", post(pair).delete(unpair))
        .route("/v1/prove", post(prove))
        .route("/v1/engine", post(enter_engine))
        .route("/v1/status", get(status))
        .route("/v1/session", post(session))
        .route("/v1/ws", get(connect))
        .route("/v1/media/{id}", get(media))
        .route("/v1/media/{id}/convert", post(convert_media))
        .route("/v1/outputs/{id}", put(output))
        .route("/v1/encode", post(encode))
        .route("/v1/encode/{id}", delete(encode_abort))
        .route("/v1/encode/{id}/audio", put(encode_audio))
        .route("/v1/encode/{id}/frames", post(encode_frames))
        .route("/v1/encode/{id}/finish", post(encode_finish))
        .route("/v1/convert", post(convert_body))
        .route("/v1/convert/{id}", get(convert_status).delete(convert_cancel))
        .route("/v1/convert/{id}/file", get(convert_file))
        .route("/v1/reveal", post(reveal))
        .route("/v1/agent/tools", get(agent_tools))
        .route("/v1/agent/call", post(agent_call))
        .route("/v1/control/link", post(control_link))
        .route("/v1/control/quit", post(control_quit))
        .route("/v1/{*rest}", any(async || ApiError::not_found("No such route.")))
        .fallback(app_file)
        .layer(from_fn_with_state(app.clone(), guard))
        .with_state(app)
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::BAD_REQUEST);
        let mut response = json_response(&json!({ "error": self }));
        *response.status_mut() = status;
        response
    }
}

fn json_response(value: &Value) -> Response {
    let mut response = Response::new(Body::from(value.to_string()));
    let kind = HeaderValue::from_static("application/json");
    response.headers_mut().insert(header::CONTENT_TYPE, kind);
    response
}

fn empty() -> Response {
    StatusCode::NO_CONTENT.into_response()
}

// ---------------------------------------------------------------------------
// The guard

async fn guard(State(app): State<App>, request: Request, next: Next) -> Response {
    let origin = match admit(&app, &request) {
        Ok(origin) => origin,
        Err(error) => return secured(error.into_response()),
    };
    let private_network = request.headers().contains_key("access-control-request-private-network");
    let preflight = request.method() == Method::OPTIONS;
    let mut response = if preflight { empty() } else { next.run(request).await };
    if let Some(origin) = origin {
        let headers = response.headers_mut();
        headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
        headers.append(header::VARY, HeaderValue::from_static("Origin"));
        if preflight {
            let mut allow = |name: &'static str, value: &'static str| {
                headers.insert(name, HeaderValue::from_static(value));
            };
            allow("access-control-allow-methods", "GET, POST, PUT, DELETE");
            allow(
                "access-control-allow-headers",
                "authorization, content-type, range, x-file-name, x-session",
            );
            allow("access-control-max-age", "600");
            if private_network {
                allow("access-control-allow-private-network", "true");
            }
        } else {
            headers.insert(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                HeaderValue::from_static("content-length, content-range, accept-ranges"),
            );
        }
    }
    secured(response)
}

/// Who may talk at all. Returns the origin to echo in the CORS headers.
fn admit(app: &App, request: &Request) -> Result<Option<HeaderValue>> {
    let port = app.config.port;
    let is_ours = |host: &str| {
        host.rsplit_once(':').is_some_and(|(name, given)| {
            given.parse() == Ok(port) && (name == "127.0.0.1" || name == "localhost")
        })
    };
    // A site can point its own name at 127.0.0.1 and be same-origin with us.
    // The name it was reached by gives it away.
    let mut hosts = request.headers().get_all(header::HOST).iter();
    let host = hosts.next().and_then(|host| host.to_str().ok());
    let target = request.uri().authority().map(|authority| authority.as_str());
    if !host.is_some_and(is_ours) || hosts.next().is_some() || !target.is_none_or(is_ours) {
        return Err(
            ApiError::new("wrong_host", "This server only answers to its own address.").status(403)
        );
    }
    let mut origins = request.headers().get_all(header::ORIGIN).iter();
    let refused = || {
        ApiError::new("origin_not_allowed", "This site may not talk to the Companion.").status(403)
    };
    let Some(origin) = origins.next() else {
        // Browsers leave `Origin` out of what a page only embeds or follows,
        // and say where it comes from here. Nobody embeds the API.
        let site = request.headers().get("sec-fetch-site").map(HeaderValue::as_bytes);
        let foreign = matches!(site, Some(b"cross-site" | b"same-site"));
        return if foreign && request.uri().path().starts_with("/v1/") {
            Err(refused())
        } else {
            Ok(None)
        };
    };
    let allowed = origin.to_str().is_ok_and(|origin| {
        origin == EDITOR_ORIGIN
            || app.config.own_origins().iter().any(|own| own == origin)
            || app.config.allow_origins.iter().any(|allowed| allowed == origin)
    });
    if !allowed || origins.next().is_some() {
        return Err(refused());
    }
    Ok(Some(origin.clone()))
}

fn secured(mut response: Response) -> Response {
    let headers = response.headers_mut();
    for (name, value) in [
        ("cross-origin-resource-policy", "same-origin"),
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("content-security-policy", "frame-ancestors 'none'"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}

fn origin(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::ORIGIN).and_then(|origin| origin.to_str().ok())
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers.get(header::AUTHORIZATION)?.to_str().ok()?.strip_prefix("Bearer ")
}

fn page(app: &App, headers: &HeaderMap) -> Result<Page> {
    let mut page = bearer(headers)
        .and_then(|token| app.auth.page(token, origin(headers), &app.config.own_origins()))
        .ok_or_else(unauthorized)?;
    // An older page sends none, and shares what it starts with its other tabs.
    if let Some(session) = headers.get("x-session") {
        let known = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_');
        let session = session.to_str().unwrap_or_default();
        if !(1..=64).contains(&session.len()) || !session.bytes().all(known) {
            return Err(ApiError::new("invalid_request", "X-Session is not a page id."));
        }
        page.session = session.to_owned();
    }
    Ok(page)
}

/// Agent processes have no origin. A request that has one comes from a page,
/// and no page gets in here, not even with the right secret.
fn agent(app: &App, headers: &HeaderMap) -> Result<()> {
    if headers.contains_key(header::ORIGIN) || headers.contains_key("sec-fetch-site") {
        return Err(ApiError::new("not_for_pages", "Pages may not use this.").status(403));
    }
    match bearer(headers) {
        Some(secret) if app.auth.is_agent(secret) => Ok(()),
        _ => Err(unauthorized()),
    }
}

async fn read_json<T: DeserializeOwned>(body: Body) -> Result<T> {
    let bytes = axum::body::to_bytes(body, MAX_JSON).await.map_err(|_| {
        ApiError::new("body_too_large", "The request is too large, or was cut short.").status(413)
    })?;
    serde_json::from_slice(&bytes).map_err(|err| {
        ApiError::new("invalid_request", format!("The request is malformed: {err}."))
    })
}

// ---------------------------------------------------------------------------
// Getting in

async fn hello() -> Response {
    json_response(&json!({ "app": "selfcut-companion", "version": VERSION, "protocol": PROTOCOL }))
}

async fn pair(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    let origin = origin(&headers).ok_or_else(|| {
        ApiError::new("origin_missing", "Only a page in a browser can be paired.").status(403)
    })?;
    let request: PairRequest = read_json(body).await?;
    let paired = app.auth.pair(&request, origin, app.config.port).await?;
    Ok(json_response(&json!(paired)))
}

/// Asked before a page or an agent process hands over what it has.
async fn prove(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    #[derive(Deserialize)]
    struct Prove {
        id: String,
        nonce: String,
    }
    let Prove { id, nonce } = read_json(body).await?;
    let proof = app.auth.prove(&id, &nonce, origin(&headers), app.config.port)?;
    Ok(json_response(&json!({ "proof": proof })))
}

async fn unpair(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    let page = page(&app, &headers)?;
    app.auth.forget(page.credential)?;
    app.revoke(page.credential);
    Ok(empty())
}

async fn enter_engine(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    #[derive(Deserialize)]
    struct Enter {
        ticket: String,
    }
    let expected = app.config.engine_origin();
    if origin(&headers) != Some(expected.as_str()) {
        return Err(ApiError::new(
            "origin_not_allowed",
            "Only the Companion's own page may do this.",
        )
        .status(403));
    }
    let Enter { ticket } = read_json(body).await?;
    let token = app.auth.enter_engine(&ticket, &expected)?;
    Ok(json_response(&json!({ "token": token })))
}

async fn status(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    if page(&app, &headers).is_err() {
        // Says the right thing for both: a page is told its token is worth
        // nothing, not that it is a page.
        match bearer(&headers) {
            Some(secret) if origin(&headers).is_none() && app.auth.is_agent(secret) => {}
            _ => return Err(unauthorized()),
        }
    }
    Ok(json_response(&app.status().await))
}

async fn session(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    let page = page(&app, &headers)?;
    Ok(json_response(&json!({ "ticket": app.auth.session_ticket(page) })))
}

// ---------------------------------------------------------------------------
// The session

async fn connect(
    State(app): State<App>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response> {
    let ticket = headers
        .get_all(header::SEC_WEBSOCKET_PROTOCOL)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .find_map(|protocol| protocol.trim().strip_prefix("ticket."))
        .ok_or_else(unauthorized)?;
    let page = app.auth.enter_session(ticket, origin(&headers).ok_or_else(unauthorized)?)?;
    Ok(upgrade
        .protocols(["selfcut.v1"])
        .max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| talk(app, page, socket)))
}

async fn talk(app: App, page: Page, mut socket: WebSocket) {
    let first = tokio::time::timeout(Duration::from_secs(15), socket.recv()).await;
    let hello = match first {
        Ok(Some(Ok(Message::Text(text)))) => serde_json::from_str(&text).ok(),
        _ => None,
    };
    let Some(FromPage::Hello { role, protocol, app_version, access, project }) = hello else {
        return close(socket, 4400, "expected a hello").await;
    };
    if protocol != PROTOCOL {
        return close(socket, 4426, "protocol not supported").await;
    }
    // A tab does not get to be the engine, which obeys agents without asking.
    if role != page.role {
        return close(socket, 4403, "wrong role").await;
    }
    let hello = PageHello { role, access, app_version, project };
    let (id, mut outbox) = app.hub.attach(hello, page.credential);
    let owner = page.owner();
    let present = app.presence.enter(owner.clone());
    if role == Role::Tab {
        app.visit.begin();
    }
    log!("page connected: {role:?}");

    let mut pings = tokio::time::interval(PING);
    let mut heard = tokio::time::Instant::now();
    let mut closing = None;
    loop {
        tokio::select! {
            message = outbox.recv() => {
                // Removed from the hub: revoked, or the engine is being stopped.
                let Some(message) = message else {
                    closing = Some((4401, "no longer welcome"));
                    break;
                };
                if !send(&mut socket, Message::text(encode_message(&message))).await {
                    break;
                }
            }
            message = socket.recv() => {
                heard = tokio::time::Instant::now();
                match message {
                    Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                        Ok(message) => app.hub.receive(id, message),
                        // From a newer page, perhaps. Not worth the session.
                        Err(err) => log!("message not understood: {err}"),
                    },
                    Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Binary(_))) => {}
                    Some(Ok(Message::Close(_)) | Err(_)) | None => break,
                }
            }
            _ = pings.tick() => {
                if heard.elapsed() > SILENCE
                    || !send(&mut socket, Message::Ping(Default::default())).await
                {
                    // Not how a closed tab ends. The machine slept, more likely,
                    // and a tab in the background is slow to come back.
                    if role == Role::Tab {
                        app.visit.expect();
                    }
                    break;
                }
            }
        }
    }
    app.hub.remove(id);
    drop(present);
    log!("page disconnected: {role:?}");
    match closing {
        Some((code, reason)) => close(socket, code, reason).await,
        None => drop(socket),
    }
    if role == Role::Tab {
        tokio::time::sleep(GRACE).await;
    }
    if !app.presence.has(&owner) {
        app.drop_work_of(&owner);
    }
}

fn encode_message(message: &ToPage) -> String {
    serde_json::to_string(message).expect("plain data")
}

/// False when the page is gone, or as good as: it stopped reading.
async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(tokio::time::timeout(SILENCE, socket.send(message)).await, Ok(Ok(())))
}

async fn close(mut socket: WebSocket, code: u16, reason: &'static str) {
    let frame = axum::extract::ws::CloseFrame { code, reason: reason.into() };
    send(&mut socket, Message::Close(Some(frame))).await;
    let _ = tokio::time::timeout(Duration::from_secs(1), socket.close()).await;
}

// ---------------------------------------------------------------------------
// Files in and out

async fn media(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    page(&app, &headers)?;
    let (path, _) = app.media.open(&id)?;
    send_file(&path, &headers, ()).await
}

/// Streams a file, or the one range of it that was asked for. `keep` lives as
/// long as the transfer.
async fn send_file<K: Send + 'static>(
    path: &Path,
    headers: &HeaderMap,
    keep: K,
) -> Result<Response> {
    let gone = |_| ApiError::not_found(format!("{} cannot be read.", base_name(path)));
    let mut file = tokio::fs::File::open(path).await.map_err(gone)?;
    let size = file.metadata().await.map_err(gone)?.len();
    let asked = headers.get(header::RANGE).and_then(|range| range.to_str().ok());
    let range = asked.map_or(Asked::All, |range| parse_range(range, size));
    let (status, start, end) = match range {
        Asked::All => (StatusCode::OK, 0, size),
        Asked::Part(start, end) => (StatusCode::PARTIAL_CONTENT, start, end),
        Asked::Beyond => {
            let mut response =
                ApiError::new("range_not_satisfiable", "Beyond the end of the file.")
                    .status(416)
                    .into_response();
            let range = format!("bytes */{size}").parse().expect("ASCII");
            response.headers_mut().insert(header::CONTENT_RANGE, range);
            return Ok(response);
        }
    };
    file.seek(SeekFrom::Start(start)).await.map_err(gone)?;
    let state = (file, end - start, keep);
    let chunks = futures_util::stream::try_unfold(state, |(mut file, left, keep)| async move {
        if left == 0 {
            return Ok(None);
        }
        let mut chunk = bytes::BytesMut::with_capacity(left.min(CHUNK as u64) as usize);
        let read = (&mut file).take(left).read_buf(&mut chunk).await?;
        if read == 0 {
            // Truncated under our feet. The length was announced, so the only
            // honest way out is to break the connection.
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        Ok::<_, std::io::Error>(Some((chunk.freeze(), (file, left - read as u64, keep))))
    });
    let mut response = Response::new(Body::from_stream(chunks));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    let kind = HeaderValue::from_static("application/octet-stream");
    headers.insert(header::CONTENT_TYPE, kind);
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(end - start));
    if status == StatusCode::PARTIAL_CONTENT {
        let range = format!("bytes {start}-{}/{size}", end - 1).parse().expect("ASCII");
        headers.insert(header::CONTENT_RANGE, range);
    }
    Ok(response)
}

#[derive(Debug, PartialEq)]
enum Asked {
    All,
    /// End excluded.
    Part(u64, u64),
    Beyond,
}

/// One range. Several, or something unreadable, get the whole file, which the
/// standard allows and which no media reader asks for.
fn parse_range(text: &str, size: u64) -> Asked {
    let Some((start, end)) = text.strip_prefix("bytes=").and_then(|range| range.split_once('-'))
    else {
        return Asked::All;
    };
    let (start, end) = (start.trim(), end.trim());
    let (start, end) = match (start.parse::<u64>(), end.parse::<u64>()) {
        (Ok(start), Ok(end)) if start <= end => (start, end.saturating_add(1).min(size)),
        (Ok(start), Err(_)) if end.is_empty() => (start, size),
        (Err(_), Ok(last)) if start.is_empty() && last > 0 => (size.saturating_sub(last), size),
        (Err(_), Ok(_)) if start.is_empty() => return Asked::Beyond,
        _ => return Asked::All,
    };
    if start >= size { Asked::Beyond } else { Asked::Part(start, end) }
}

async fn output(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response> {
    page(&app, &headers)?;
    let _busy = app.activity.begin();
    let draft = app.outputs.draft(&id)?;
    if save(body, draft.temp()).await? == 0 {
        return Err(interrupted());
    }
    let file = blocking(move || draft.commit()).await?;
    log!("output written: {} bytes", file.size);
    Ok(delivered(&file))
}

fn delivered(file: &crate::outputs::OutputFile) -> Response {
    let (path, name) = (&file.path, base_name(&file.path));
    json_response(&json!({ "path": path, "name": name, "size": file.size }))
}

async fn reveal(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    #[derive(Deserialize)]
    struct Reveal {
        path: std::path::PathBuf,
    }
    page(&app, &headers)?;
    let Reveal { path } = read_json(body).await?;
    if !app.outputs.is_ours(&path) || !path.is_file() {
        return Err(ApiError::not_found(
            "This file was not written by the Companion since it started, or is gone.",
        ));
    }
    platform::reveal(&path);
    Ok(empty())
}

// ---------------------------------------------------------------------------
// ffmpeg

async fn encode(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    let page = page(&app, &headers)?;
    let request: EncodeRequest = read_json(body).await?;
    let started = app.encodes.start(request, page.owner()).await?;
    Ok(json_response(&json!(started)))
}

async fn encode_audio(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response> {
    app.encodes.check(&id, &page(&app, &headers)?)?;
    app.encodes.audio(&id, body).await?;
    Ok(empty())
}

async fn encode_frames(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Body,
) -> Result<Response> {
    app.encodes.check(&id, &page(&app, &headers)?)?;
    let index = query
        .as_deref()
        .and_then(|query| query.split('&').find_map(|pair| pair.strip_prefix("index=")))
        .and_then(|index| index.parse().ok())
        .ok_or_else(|| ApiError::new("invalid_request", "index says which frame comes first."))?;
    let length = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok())
        .and_then(|length| length.parse().ok());
    app.encodes.frames(&id, index, length, body).await?;
    Ok(empty())
}

async fn encode_finish(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    app.encodes.check(&id, &page(&app, &headers)?)?;
    Ok(delivered(&app.encodes.finish(&id).await?))
}

async fn encode_abort(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    // Already over is what was asked for.
    if app.encodes.check(&id, &page(&app, &headers)?).is_ok() {
        app.encodes.abort(&id);
    }
    Ok(empty())
}

async fn convert_media(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let page = page(&app, &headers)?;
    let (path, item) = app.media.open(&id)?;
    let id = app.converts.from_path(path, &item.name, page.owner()).await?;
    Ok(json_response(&json!({ "id": id })))
}

async fn convert_body(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    let page = page(&app, &headers)?;
    let name = headers.get("x-file-name").and_then(|name| name.to_str().ok()).unwrap_or("video");
    let id = app.converts.from_body(body, &percent_decode(name), page.owner()).await?;
    Ok(json_response(&json!({ "id": id })))
}

fn percent_decode(text: &str) -> String {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.as_bytes();
    while let [first, tail @ ..] = rest {
        let decoded = (*first == b'%')
            .then(|| tail.get(..2).and_then(|hex| std::str::from_utf8(hex).ok()))
            .flatten()
            .and_then(crate::util::unhex);
        match decoded {
            Some(byte) => {
                bytes.extend(byte);
                rest = &tail[2..];
            }
            None => {
                bytes.push(*first);
                rest = tail;
            }
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

async fn convert_status(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    app.converts.check(&id, &page(&app, &headers)?)?;
    Ok(json_response(&json!(app.converts.status(&id)?)))
}

async fn convert_file(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    app.converts.check(&id, &page(&app, &headers)?)?;
    let (path, _, job) = app.converts.file(&id)?;
    send_file(&path, &headers, job).await
}

async fn convert_cancel(
    State(app): State<App>,
    UrlPath(id): UrlPath<String>,
    headers: HeaderMap,
) -> Result<Response> {
    if app.converts.check(&id, &page(&app, &headers)?).is_ok() {
        app.converts.cancel(&id);
    }
    Ok(empty())
}

// ---------------------------------------------------------------------------
// Agents and the other processes of this program

async fn agent_tools(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    agent(&app, &headers)?;
    Ok(json_response(&agent::tools(&app)))
}

async fn agent_call(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    agent(&app, &headers)?;
    let call: AgentCall = read_json(body).await?;
    let (events, mut received) = mpsc::unbounded_channel();
    let busy = app.activity.begin();
    let work = tokio::spawn(agent::call(app.clone(), call, events));
    let (mut lines, body) = futures_channel_body();
    tokio::spawn(async move {
        let _busy = busy;
        // Whoever stops reading has canceled, also in the long silences between
        // two steps: the end of the connection drops the other half of `lines`.
        let work = AbortOnDrop(work);
        let mut answered = false;
        loop {
            let event = tokio::select! {
                event = received.recv() => event,
                () = lines.closed() => return,
            };
            let Some(event) = event else { break };
            answered = matches!(event, AgentEvent::Result { .. });
            if !lines.send(&event).await || answered {
                break;
            }
        }
        if !answered {
            let text = "The tool ended without a result.";
            let _ = lines
                .send(&AgentEvent::Result {
                    content: vec![json!({ "type": "text", "text": text })],
                    structured_content: None,
                    is_error: true,
                })
                .await;
        }
        drop(work);
    });
    let mut response = Response::new(body);
    let kind = HeaderValue::from_static("application/x-ndjson");
    response.headers_mut().insert(header::CONTENT_TYPE, kind);
    Ok(response)
}

struct AbortOnDrop(tokio::task::JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct LineSender(mpsc::Sender<std::io::Result<bytes::Bytes>>);

fn futures_channel_body() -> (LineSender, Body) {
    let (sender, receiver) = mpsc::channel(16);
    let lines = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|line| (line, receiver))
    });
    (LineSender(sender), Body::from_stream(lines))
}

impl LineSender {
    async fn send(&mut self, event: &AgentEvent) -> bool {
        let mut line = serde_json::to_vec(event).expect("plain data");
        line.push(b'\n');
        self.0.send(Ok(line.into())).await.is_ok()
    }

    async fn closed(&self) {
        self.0.closed().await;
    }
}

async fn control_link(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    #[derive(Deserialize)]
    struct Link {
        url: String,
    }
    agent(&app, &headers)?;
    let Link { url } = read_json(body).await?;
    app.open_link(&url)?;
    Ok(empty())
}

async fn control_quit(State(app): State<App>, headers: HeaderMap, body: Body) -> Result<Response> {
    #[derive(Default, Deserialize)]
    #[serde(default, rename_all = "camelCase")]
    struct Quit {
        /// Not in the middle of an export, a conversion or a call.
        if_idle: bool,
    }
    agent(&app, &headers)?;
    let Quit { if_idle } = read_json(body).await?;
    if if_idle && app.activity.is_busy() {
        return Err(ApiError::new("busy", "The Companion is working.").status(409));
    }
    // After the answer is out.
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        app.exit(Exit::Quit);
    });
    Ok(empty())
}

// ---------------------------------------------------------------------------
// The embedded editor

async fn app_file(request: Request) -> Response {
    if !matches!(*request.method(), Method::GET | Method::HEAD) {
        return ApiError::new("method_not_allowed", "Only GET.").status(405).into_response();
    }
    web::serve(request.uri().path(), request.headers())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges() {
        for (text, expected) in [
            ("bytes=0-3", Asked::Part(0, 4)),
            ("bytes=5-", Asked::Part(5, 10)),
            ("bytes=-3", Asked::Part(7, 10)),
            ("bytes=-30", Asked::Part(0, 10)),
            ("bytes=8-500", Asked::Part(8, 10)),
            ("bytes=9-9", Asked::Part(9, 10)),
            ("bytes=10-", Asked::Beyond),
            ("bytes=-0", Asked::Beyond),
            ("bytes=5-2", Asked::All),
            ("bytes=0-1,4-5", Asked::All),
            ("lines=0-1", Asked::All),
            ("bytes=x-y", Asked::All),
        ] {
            assert_eq!(parse_range(text, 10), expected, "{text}");
        }
        assert_eq!(parse_range("bytes=0-0", 0), Asked::Beyond);
    }

    #[test]
    fn file_names_survive_the_header() {
        assert_eq!(percent_decode("R%C3%A9union%20%231.avi"), "Réunion #1.avi");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%2"), "%zz%2");
    }
}
