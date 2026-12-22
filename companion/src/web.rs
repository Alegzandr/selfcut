//! The editor inside the binary: what the engine's browser loads.

use std::io::Read;

use axum::body::Body;
use axum::http::{HeaderMap, HeaderValue, Response, StatusCode, header};
use bytes::Bytes;

/// Name, start, end, compressed or not.
type Entry = (&'static str, usize, usize, bool);

static FILES: &[Entry] = &include!(concat!(env!("OUT_DIR"), "/web.rs"));
static BLOB: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/web.bin"));

pub fn is_embedded() -> bool {
    !FILES.is_empty()
}

pub fn serve(path: &str, headers: &HeaderMap) -> Response<Body> {
    if path == "/" || path == "/app" {
        return redirect("/app/");
    }
    let name = path.trim_start_matches('/');
    let name = if name.ends_with('/') { format!("{name}index.html") } else { name.to_owned() };
    let Some(&(name, start, end, gzip)) = FILES.iter().find(|file| file.0 == name) else {
        return plain(StatusCode::NOT_FOUND, "Not found.");
    };
    let stored = &BLOB[start..end];
    let unpack = gzip && !accepts_gzip(headers);
    let body = if unpack {
        let mut bytes = Vec::new();
        if flate2::read::GzDecoder::new(stored).read_to_end(&mut bytes).is_err() {
            return plain(StatusCode::INTERNAL_SERVER_ERROR, "Damaged file.");
        }
        Bytes::from(bytes)
    } else {
        Bytes::from_static(stored)
    };
    let mut response = Response::new(Body::from(body));
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type(name)));
    if gzip && !unpack {
        headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
    }
    headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
    // Names under assets/ carry a hash of their content.
    let cache = if name.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    // What makes the page cross-origin isolated, as the service worker does on
    // the static host. The middleware adds the rest.
    headers.insert("cross-origin-opener-policy", HeaderValue::from_static("same-origin"));
    headers.insert("cross-origin-embedder-policy", HeaderValue::from_static("require-corp"));
    response
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    headers
        .get_all(header::ACCEPT_ENCODING)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|coding| {
            let mut parts = coding.split(';').map(str::trim);
            matches!(parts.next(), Some("gzip" | "*")) && parts.next() != Some("q=0")
        })
}

fn redirect(to: &'static str) -> Response<Body> {
    let mut response = plain(StatusCode::TEMPORARY_REDIRECT, "");
    response.headers_mut().insert(header::LOCATION, HeaderValue::from_static(to));
    response
}

fn plain(status: StatusCode, text: &'static str) -> Response<Body> {
    let mut response = Response::new(Body::from(text));
    *response.status_mut() = status;
    let kind = HeaderValue::from_static("text/plain; charset=utf-8");
    response.headers_mut().insert(header::CONTENT_TYPE, kind);
    response
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "webmanifest" => "application/json",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "png" => "image/png",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}
