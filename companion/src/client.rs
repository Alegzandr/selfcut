//! How another process of this binary (`mcp`, `status`, a second launch) talks
//! to the running Companion.

use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper::body::Incoming;
use hyper::client::conn::http1;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use tokio::net::TcpStream;

use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::{install, instance};

/// From a cold start to a listening server, virus scanner included.
const START: Duration = Duration::from_secs(20);
/// For an answer that is not a stream.
const ANSWER: Duration = Duration::from_secs(60);

#[derive(Debug, Clone)]
pub struct Client {
    port: u16,
    secret: String,
    pub version: String,
}

/// One JSON object per line, as they arrive. Dropping it closes the connection,
/// which is how `/v1/agent/call` is cancelled.
pub struct Lines {
    body: Incoming,
    buffer: Vec<u8>,
    done: bool,
}

/// `unreachable` and `unauthorized` mean the request was never processed and
/// can be sent again to a Companion found again. Any other failure may have
/// come after the work was done.
impl Client {
    /// The running instance, if there is one that answers.
    pub async fn find(config: &Config) -> Option<Self> {
        let found = instance::find(&config.state_dir)?;
        let client = Self { port: found.port, secret: found.secret, version: found.version };
        client.get("/v1/hello").await.is_ok().then_some(client)
    }

    /// Same, starting the tray app when there is none.
    pub async fn find_or_start(config: &Config) -> Result<Self> {
        if let Some(client) = Self::find(config).await {
            return Ok(client);
        }
        // One that is just coming up holds the lock before it listens.
        if !instance::is_running(&config.state_dir) {
            install::launch(config).map_err(|err| {
                ApiError::new("unreachable", format!("The Companion does not start: {err}."))
            })?;
        }
        let deadline = tokio::time::Instant::now() + START;
        while tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Some(client) = Self::find(config).await {
                return Ok(client);
            }
        }
        Err(ApiError::new(
            "unreachable",
            "The Companion was started but does not answer. `selfcut-companion doctor` may tell why.",
        ))
    }

    pub async fn get(&self, path: &str) -> Result<Value> {
        self.json(Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: &Value) -> Result<Value> {
        self.json(Method::POST, path, Some(body)).await
    }

    /// No time limit: a render takes what it takes.
    pub async fn stream(&self, path: &str, body: &Value) -> Result<Lines> {
        let response = self.send(Method::POST, path, Some(body)).await?;
        Ok(Lines { body: response.into_body(), buffer: Vec::new(), done: false })
    }

    async fn json(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value> {
        let answer = async {
            let response = self.send(method, path, body).await?;
            let bytes = response.into_body().collect().await.map_err(lost)?.to_bytes();
            if bytes.is_empty() {
                return Ok(Value::Null);
            }
            serde_json::from_slice(&bytes).map_err(|_| garbled())
        };
        tokio::time::timeout(ANSWER, answer)
            .await
            .map_err(|_| ApiError::new("timeout", "The Companion did not answer in time."))?
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Response<Incoming>> {
        let unreachable =
            |_| ApiError::new("unreachable", "The Companion is not running, or just stopped.");
        let stream = TcpStream::connect(("127.0.0.1", self.port)).await.map_err(unreachable)?;
        let (mut sender, connection) = http1::handshake(TokioIo::new(stream))
            .await
            .map_err(|_| ApiError::new("unreachable", "The Companion is not answering."))?;
        // Ends by itself once the response, or whoever reads it, is gone.
        tokio::spawn(connection);
        let body = body.map(Value::to_string).unwrap_or_default();
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header("host", format!("127.0.0.1:{}", self.port))
            .header("authorization", format!("Bearer {}", self.secret))
            .header("content-type", "application/json")
            .body(Full::new(Bytes::from(body)))
            .map_err(|_| garbled())?;
        let response = sender.send_request(request).await.map_err(lost)?;
        if response.status().is_success() {
            return Ok(response);
        }
        let status = response.status();
        let bytes = response.into_body().collect().await.map_err(lost)?.to_bytes();
        let error = serde_json::from_slice::<Value>(&bytes)
            .ok()
            .and_then(|mut body| serde_json::from_value(body["error"].take()).ok());
        Err(match error {
            _ if status == StatusCode::UNAUTHORIZED => ApiError::new(
                "unauthorized",
                "The Companion was restarted and no longer knows this client.",
            )
            .status(401),
            Some(error) => error,
            None => garbled(),
        })
    }
}

impl Lines {
    /// `None` at the end. A connection that breaks before that is an error, so
    /// that half an answer never passes for a whole one.
    pub async fn next(&mut self) -> Option<Result<Value>> {
        loop {
            if let Some(end) = self.buffer.iter().position(|&byte| byte == b'\n') {
                let line: Vec<u8> = self.buffer.drain(..=end).collect();
                if line.trim_ascii().is_empty() {
                    continue;
                }
                return Some(serde_json::from_slice(&line).map_err(|_| garbled()));
            }
            if self.done {
                return None;
            }
            match self.body.frame().await {
                Some(Ok(frame)) => {
                    if let Some(data) = frame.data_ref() {
                        self.buffer.extend_from_slice(data);
                    }
                }
                Some(Err(err)) => {
                    self.done = true;
                    self.buffer.clear();
                    return Some(Err(lost(err)));
                }
                None => {
                    self.done = true;
                    if !self.buffer.is_empty() {
                        self.buffer.push(b'\n');
                    }
                }
            }
        }
    }
}

fn lost(_: hyper::Error) -> ApiError {
    ApiError::new(
        "connection_lost",
        "The connection to the Companion broke. What was asked may have been done.",
    )
}

fn garbled() -> ApiError {
    ApiError::new("bad_answer", "The Companion answered something unexpected.")
}
