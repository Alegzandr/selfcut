//! How another process of this binary (`mcp`, `status`, a second launch) talks
//! to the running Companion.

use std::path::PathBuf;
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::client::conn::http1;
use hyper::http::request::Builder;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde_json::Value;
use tokio::net::TcpStream;

use crate::app::App;
use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::proof::{Key, encode, matches};
use crate::util::{random_token, sha256};
use crate::{install, instance};

/// From a cold start to a listening server, virus scanner included.
const START: Duration = Duration::from_secs(20);
/// For an answer that is not a stream.
const ANSWER: Duration = Duration::from_secs(60);
/// The running one computes two hashes.
const PROOF: Duration = Duration::from_secs(10);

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

    /// One in this very process.
    pub(crate) fn of(app: &App) -> Self {
        let version = crate::config::version().to_owned();
        Self { port: app.config.port, secret: app.secret.clone(), version }
    }

    /// Same, starting the tray app when there is none.
    pub async fn find_or_start(config: &Config) -> Result<Self> {
        if let Some(client) = Self::find(config).await {
            return Ok(client);
        }
        // One that is just coming up holds the lock before it listens.
        if !instance::is_running(&config.state_dir) {
            install::launch(&for_everyone(config)).map_err(|err| {
                ApiError::new("unreachable", format!("The Companion does not start: {err}."))
            })?;
        }
        Self::find_started(config).await
    }

    /// The one that was just started, once it answers.
    pub async fn find_started(config: &Config) -> Result<Self> {
        let deadline = tokio::time::Instant::now() + START;
        while tokio::time::Instant::now() < deadline {
            if let Some(client) = Self::find(config).await {
                return Ok(client);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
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
        let bytes = self.bytes(method, path, body).await?;
        if bytes.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_slice(&bytes).map_err(|_| garbled())
    }

    pub(crate) async fn bytes(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Bytes> {
        let answer = async {
            let response = self.send(method, path, body).await?;
            Ok(response.into_body().collect().await.map_err(lost)?.to_bytes())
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
            || ApiError::new("unreachable", "The Companion is not running, or just stopped.");
        let stream = TcpStream::connect(("127.0.0.1", self.port)).await;
        let stream = stream.map_err(|_| unreachable())?;
        let (mut sender, connection) = http1::handshake(TokioIo::new(stream))
            .await
            .map_err(|_| ApiError::new("unreachable", "The Companion is not answering."))?;
        // Ends by itself once the response, or whoever reads it, is gone.
        tokio::spawn(connection);
        self.check_who_answers(&mut sender).await?;
        sender.ready().await.map_err(|_| unreachable())?;
        let request = self
            .request(method, path)
            .header("authorization", format!("Bearer {}", self.secret))
            .body(payload(body))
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
            _ if status == StatusCode::UNAUTHORIZED => unknown_here(),
            Some(error) => error,
            None => garbled(),
        })
    }

    /// The port may since belong to another program, another user's included:
    /// it gets neither the secret nor the request before it has shown that it
    /// knows the first. On the very connection that is then used, so that
    /// nobody can step in between.
    async fn check_who_answers(&self, sender: &mut http1::SendRequest<Full<Bytes>>) -> Result<()> {
        let stranger = || {
            ApiError::new("unreachable", "Another program answers on the port of the Companion.")
        };
        let (hash, nonce) = (sha256(&self.secret), random_token());
        let key = Key(&hash);
        let question = serde_json::json!({ "id": encode(&key.id()), "nonce": nonce });
        let request = self.request(Method::POST, "/v1/prove");
        let request = request.body(payload(Some(&question))).map_err(|_| garbled())?;
        let answer = async {
            // Nothing was asked for yet, so whatever fails here can be repeated.
            let response = sender.send_request(request).await.map_err(|_| stranger())?;
            let status = response.status();
            let body = Limited::new(response.into_body(), 64 * 1024).collect().await;
            let bytes = body.map_err(|_| stranger())?.to_bytes();
            Ok((status, serde_json::from_slice::<Value>(&bytes).unwrap_or_default()))
        };
        let (status, answer) =
            tokio::time::timeout(PROOF, answer).await.map_err(|_| stranger())??;
        if status == StatusCode::NOT_FOUND && answer["error"]["code"] == "unknown" {
            return Err(unknown_here());
        }
        let proof = answer["proof"].as_str().unwrap_or_default();
        if matches(&key.prove(self.port, &nonce), proof) { Ok(()) } else { Err(stranger()) }
    }

    fn request(&self, method: Method, path: &str) -> Builder {
        Request::builder()
            .method(method)
            .uri(path)
            .header("host", format!("127.0.0.1:{}", self.port))
            .header("content-type", "application/json")
    }
}

fn unknown_here() -> ApiError {
    ApiError::new("unauthorized", "The Companion was restarted and no longer knows this client.")
        .status(401)
}

fn payload(body: Option<&Value>) -> Full<Bytes> {
    Full::new(Bytes::from(body.map(Value::to_string).unwrap_or_default()))
}

/// The folders this process was given with `--root`, for the calls it makes: the
/// Companion that answers them may have been started by anything else. `None`
/// for the default ones, spelled out or not.
pub fn own_roots(config: &Config) -> Option<Vec<PathBuf>> {
    let (first, others) = config.roots.split_first()?;
    // The default home of projects is a folder of its own when it is not in the
    // user's home, on another drive for instance.
    let videos = config.projects_dir.parent();
    let usual = config.home.as_ref() == Some(first)
        && others.iter().all(|root| Some(root.as_path()) == videos);
    (!usual).then(|| config.roots.clone())
}

/// What to start the Companion with. It serves every agent and outlives this
/// one, whose folders are not for the others.
fn for_everyone(config: &Config) -> Config {
    let mut config = config.clone();
    if let Some(home) = &config.home {
        config.roots = vec![home.clone()];
    }
    config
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

#[cfg(test)]
mod tests {
    use super::*;

    fn config(args: &[&str]) -> Config {
        Config::from_args(args.iter().map(Into::into)).unwrap().0
    }

    #[test]
    fn the_folders_of_one_agent_go_with_its_calls_and_not_to_the_companion() {
        let home = std::env::home_dir().unwrap();
        let below = home.join("clips");
        let elsewhere = std::env::temp_dir().join("clips");
        let (home, below) = (home.to_str().unwrap(), below.to_str().unwrap());
        let elsewhere = elsewhere.to_str().unwrap();
        assert_eq!(own_roots(&config(&["mcp"])), None);
        for given in [vec![below], vec![elsewhere], vec![home, elsewhere], vec![below, home]] {
            let mut args: Vec<_> = given.iter().flat_map(|root| ["--root", *root]).collect();
            args.push("mcp");
            let config = config(&args);
            let roots: Vec<_> = given.iter().map(PathBuf::from).collect();
            assert_eq!(own_roots(&config), Some(roots));
            assert!(!for_everyone(&config).to_args().contains(&"--root".into()));
        }
    }
}
