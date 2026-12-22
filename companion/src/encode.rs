//! Native exports: the page composites, ffmpeg encodes.
//!
//! The page posts raw frames and every answer is the permission to send more.
//! Bytes go from the socket to ffmpeg as they arrive, so memory use does not
//! depend on the size of a frame, let alone of the film.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, ChildStdin};
use tokio::sync::{Mutex as AsyncMutex, watch};
use tokio::task::JoinHandle;

use crate::app::{Activity, Busy};
use crate::auth::{Owner, Page};
use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::ffmpeg::{Args, Ffmpeg, FormatId, NativeFormat, Video, command, rate, tail};
use crate::log;
use crate::outputs::{Draft, OutputFile, Outputs};
use crate::scratch::Scratch;
use crate::util::{base_name, lock, random_id};

/// `EncodeRequest` of the contract.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodeRequest {
    pub format: FormatId,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub frames: u64,
    pub audio: bool,
    pub name: String,
    pub video_bitrate: Option<u64>,
    pub output_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Started {
    pub id: String,
    pub name: String,
}

/// More at once than one machine encodes at a useful speed.
const MAX_SESSIONS: usize = 4;
/// A page that is alive posts something well within this, even a slow 4K frame.
const IDLE: Duration = Duration::from_secs(5 * 60);
/// Within one request, a body that stops coming.
const STALLED: Duration = Duration::from_secs(60);
/// Rewriting a long file to put its index first is the slow part.
const FINISHING: Duration = Duration::from_secs(20 * 60);

#[derive(Clone)]
pub struct Encodes(Arc<Inner>);

struct Inner {
    config: Config,
    ffmpeg: Ffmpeg,
    outputs: Outputs,
    activity: Activity,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
}

struct Session {
    owner: Owner,
    request: EncodeRequest,
    format: NativeFormat,
    ffmpeg: PathBuf,
    /// Index of the frame expected next.
    next: watch::Sender<u64>,
    canceled: watch::Sender<bool>,
    seen: Mutex<Instant>,
    work: AsyncMutex<Work>,
}

/// Only one request at a time gets to touch this.
struct Work {
    draft: Option<Draft>,
    audio: Option<(Scratch, PathBuf)>,
    encoder: Option<Encoder>,
    _busy: Busy,
}

struct Encoder {
    child: Child,
    stdin: ChildStdin,
    complaints: JoinHandle<String>,
}

impl Encodes {
    pub fn new(config: &Config, ffmpeg: Ffmpeg, outputs: Outputs, activity: Activity) -> Self {
        let sessions = Mutex::default();
        Self(Arc::new(Inner { config: config.clone(), ffmpeg, outputs, activity, sessions }))
    }

    pub async fn start(&self, request: EncodeRequest, owner: Owner) -> Result<Started> {
        check(&request)?;
        let ffmpeg = self.0.ffmpeg.require().await?.path;
        let formats = self.0.ffmpeg.formats().await;
        let format =
            formats.into_iter().find(|format| format.id == request.format).ok_or_else(|| {
                ApiError::new(
                    "format_unavailable",
                    "This machine cannot produce that format. GET /v1/status lists those it can.",
                )
                .status(409)
            })?;
        let draft = match &request.output_id {
            Some(id) => self.0.outputs.draft(id)?,
            None => {
                self.0.outputs.draft_in(&self.0.config.renders_dir, &request.name, format.ext)?
            }
        };
        let id = random_id();
        let name = base_name(draft.path());
        let work =
            Work { draft: Some(draft), audio: None, encoder: None, _busy: self.0.activity.begin() };
        let session = Arc::new(Session {
            owner,
            request,
            format,
            ffmpeg,
            next: watch::channel(0).0,
            canceled: watch::channel(false).0,
            seen: Mutex::new(Instant::now()),
            work: AsyncMutex::new(work),
        });
        let mut sessions = lock(&self.0.sessions);
        if sessions.len() >= MAX_SESSIONS {
            return Err(ApiError::new("busy", "Too many exports are running already.").status(429));
        }
        log!("encode started: {:?} {} frames", session.request.format, session.request.frames);
        sessions.insert(id.clone(), session);
        Ok(Started { id, name })
    }

    /// An id only means something to the browser it was given to.
    pub fn check(&self, id: &str, page: &Page) -> Result<()> {
        if self.session(id)?.owner.credential == page.credential { Ok(()) } else { Err(over()) }
    }

    fn session(&self, id: &str) -> Result<Arc<Session>> {
        let session = lock(&self.0.sessions).get(id).cloned();
        let session = session.ok_or_else(over)?;
        *lock(&session.seen) = Instant::now();
        Ok(session)
    }

    pub async fn audio(&self, id: &str, body: Body) -> Result<()> {
        let session = self.session(id)?;
        let abort = AbortOnDrop::new(self, id);
        let mut work = session.work.lock().await;
        if !session.request.audio || work.audio.is_some() || work.encoder.is_some() {
            abort.disarm();
            return Err(ApiError::new(
                "unexpected_audio",
                "The sound goes in once, before the first frame, for an export announced with it.",
            )
            .status(409));
        }
        let scratch = Scratch::new(&self.0.config.state_dir).map_err(io_error)?;
        let path = scratch.path().join("audio.wav");
        session.until_canceled(save(body, &path)).await??;
        work.audio = Some((scratch, path));
        abort.disarm();
        Ok(())
    }

    /// Whole frames, starting at `index`. A post that arrives ahead of its turn
    /// waits for it: two connections do not keep their order.
    pub async fn frames(
        &self,
        id: &str,
        index: u64,
        length: Option<u64>,
        body: Body,
    ) -> Result<()> {
        let session = self.session(id)?;
        let frame = session.request.frame_size();
        let left = session.request.frames.saturating_sub(index);
        // Known beforehand, a wrong size costs nothing. Discovered halfway, it
        // costs the export.
        if length.is_some_and(|bytes| bytes == 0 || bytes % frame != 0 || bytes / frame > left) {
            return Err(wrong_size(frame, left));
        }
        let mut next = session.next.subscribe();
        let turn = next.wait_for(|next| *next >= index);
        let turn = session.until_canceled(tokio::time::timeout(STALLED, turn)).await?;
        let expected = turn.ok().and_then(|next| next.ok().map(|next| *next));
        if expected != Some(index) {
            let expected = *session.next.borrow();
            return Err(ApiError::new(
                "frame_out_of_order",
                format!("Frame {expected} is expected next, not {index}."),
            )
            .status(409)
            .details(serde_json::json!({ "expected": expected })));
        }

        // From here on a failure leaves ffmpeg with part of a frame, and so does
        // a page that goes away in the middle of one.
        let abort = AbortOnDrop::new(self, id);
        let mut work = session.work.lock().await;
        if *session.next.borrow() != index {
            abort.disarm();
            return Err(
                ApiError::new("frame_out_of_order", "Two posts had the same index.").status(409)
            );
        }
        if session.request.audio && work.audio.is_none() {
            abort.disarm();
            return Err(ApiError::new(
                "audio_missing",
                "The sound goes in before the first frame.",
            )
            .status(409));
        }
        if work.encoder.is_none() {
            work.encoder = Some(session.launch(&work)?);
        }
        let encoder = work.encoder.as_mut().expect("just started");
        let fed = session.until_canceled(encoder.feed(body, left * frame)).await?;
        let bytes = match fed {
            Ok(bytes) => bytes,
            Err(Fed::Page(error)) => return Err(error),
            Err(Fed::Encoder) => {
                let encoder = work.encoder.take().expect("just used");
                return Err(encoder.failure().await);
            }
        };
        if bytes == 0 || bytes % frame != 0 {
            return Err(wrong_size(frame, left));
        }
        abort.disarm();
        *lock(&session.seen) = Instant::now();
        session.next.send_replace(index + bytes / frame);
        Ok(())
    }

    pub async fn finish(&self, id: &str) -> Result<OutputFile> {
        let session = self.session(id)?;
        let abort = AbortOnDrop::new(self, id);
        let mut work = session.work.lock().await;
        let written = *session.next.borrow();
        if written != session.request.frames {
            return Err(ApiError::new(
                "frames_missing",
                format!("{written} frames of {} arrived.", session.request.frames),
            )
            .status(409));
        }
        let encoder =
            work.encoder.take().ok_or_else(|| ApiError::internal("Nothing to finish."))?;
        let finishing = tokio::time::timeout(FINISHING, encoder.finish());
        session.until_canceled(finishing).await?.map_err(|_| {
            ApiError::new("encode_failed", "ffmpeg did not finish the file in time.").status(500)
        })??;
        let draft = work.draft.take().ok_or_else(|| ApiError::internal("Nothing to finish."))?;
        let file = blocking(move || draft.commit()).await?;
        abort.disarm();
        lock(&self.0.sessions).remove(id);
        log!("encode done: {} bytes", file.size);
        Ok(file)
    }

    /// Stop and leave nothing behind. An unknown id is one that is already over.
    pub fn abort(&self, id: &str) {
        if let Some(session) = lock(&self.0.sessions).remove(id) {
            log!("encode aborted");
            session.stop();
        }
    }

    pub fn abort_of(&self, is_theirs: impl Fn(&Owner) -> bool) {
        self.abort_where(|session| is_theirs(&session.owner));
    }

    /// Exports whose page stopped talking without saying goodbye.
    pub fn abort_idle(&self) {
        self.abort_where(|session| {
            // Someone holding the lock is a request in progress.
            session.work.try_lock().is_ok() && lock(&session.seen).elapsed() > IDLE
        });
    }

    /// On the way out. Waits for the partial files to be gone.
    pub async fn abort_all(&self) {
        let sessions: Vec<_> = lock(&self.0.sessions).drain().map(|(_, session)| session).collect();
        for session in sessions {
            session.canceled.send_replace(true);
            let _ = tokio::time::timeout(Duration::from_secs(5), session.take_down()).await;
        }
    }

    fn abort_where(&self, test: impl Fn(&Session) -> bool) {
        lock(&self.0.sessions).retain(|_, session| {
            let over = test(session);
            if over {
                log!("encode aborted");
                session.stop();
            }
            !over
        });
    }
}

impl EncodeRequest {
    fn frame_size(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height) * 4
    }
}

impl Session {
    fn launch(&self, work: &Work) -> Result<Encoder> {
        let request = &self.request;
        let video = Video::new(
            request.format,
            self.format.encoder,
            request.width,
            request.height,
            request.fps,
            request.video_bitrate,
        );
        let mut args = Args::new();
        args.all(["-hide_banner", "-loglevel", "error", "-nostats", "-y"]);
        args.all(&video.before_input);
        args.all(["-protocol_whitelist", "pipe", "-f", "rawvideo", "-pixel_format", "rgba"]);
        args.all(["-video_size".into(), format!("{}x{}", request.width, request.height)]);
        args.all(["-framerate".into(), rate(request.fps)]).all(["-i", "pipe:0"]);
        if let Some((_, audio)) = &work.audio {
            args.all(["-protocol_whitelist", "file", "-f", "wav", "-i"]).file(audio);
        }
        args.all(["-map", "0:v:0"]).all(video.output_args());
        if work.audio.is_some() {
            args.all(["-map", "1:a:0"]);
            match self.format.ext {
                "mov" => args.all(["-c:a", "pcm_s24le"]),
                _ => args.all(["-c:a", "aac", "-b:a", "320k"]),
            };
        }
        let draft = work.draft.as_ref().ok_or_else(|| ApiError::internal("No destination."))?;
        args.all(["-movflags", "+faststart", "-f", self.format.ext]).file(draft.temp());

        let mut child = command(&self.ffmpeg)
            .args(args.0)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                ApiError::new("encode_failed", format!("ffmpeg does not start: {err}.")).status(500)
            })?;
        let stdin = child.stdin.take().expect("piped");
        let complaints = tokio::spawn(tail(child.stderr.take().expect("piped")));
        Ok(Encoder { child, stdin, complaints })
    }

    async fn until_canceled<T>(&self, work: impl Future<Output = T>) -> Result<T> {
        let mut canceled = self.canceled.subscribe();
        tokio::select! {
            done = work => Ok(done),
            _ = canceled.wait_for(|canceled| *canceled) => {
                Err(ApiError::new("canceled", "This export was canceled.").status(409))
            }
        }
    }

    /// Wakes whoever is working on it, then takes down what is left. ffmpeg has
    /// to be gone before its file is removed: Windows does not delete an open one.
    fn stop(self: &Arc<Self>) {
        self.canceled.send_replace(true);
        let session = self.clone();
        tokio::spawn(async move { session.take_down().await });
    }

    async fn take_down(&self) {
        let mut work = self.work.lock().await;
        if let Some(mut encoder) = work.encoder.take() {
            let _ = encoder.child.kill().await;
        }
        work.draft.take();
        work.audio.take();
    }
}

enum Fed {
    Page(ApiError),
    Encoder,
}

impl Encoder {
    async fn feed(&mut self, body: Body, limit: u64) -> std::result::Result<u64, Fed> {
        let mut body = body.into_data_stream();
        let mut written = 0;
        while let Some(chunk) = tokio::time::timeout(STALLED, body.next())
            .await
            .map_err(|_| Fed::Page(ApiError::new("stalled", "The frames stopped coming.")))?
        {
            let chunk = chunk.map_err(|_| Fed::Page(interrupted()))?;
            written += chunk.len() as u64;
            if written > limit {
                return Err(Fed::Page(ApiError::new(
                    "too_many_frames",
                    "More frames than the export was announced with.",
                )));
            }
            self.stdin.write_all(&chunk).await.map_err(|_| Fed::Encoder)?;
        }
        Ok(written)
    }

    async fn finish(self) -> Result<()> {
        let Self { mut child, stdin, complaints } = self;
        drop(stdin);
        let status = child.wait().await.map_err(io_error)?;
        if status.success() { Ok(()) } else { Err(failed(status, complaints).await) }
    }

    /// It closed its end: it has already failed, and knows why.
    async fn failure(self) -> ApiError {
        let Self { mut child, stdin, complaints } = self;
        drop(stdin);
        match tokio::time::timeout(Duration::from_secs(5), child.wait()).await {
            Ok(Ok(status)) => failed(status, complaints).await,
            _ => ApiError::new("encode_failed", "ffmpeg stopped responding.").status(500),
        }
    }
}

async fn failed(status: ExitStatus, complaints: JoinHandle<String>) -> ApiError {
    let why = complaints.await.unwrap_or_default();
    log!("encode failed: {status}");
    let why = if why.is_empty() { status.to_string() } else { why };
    ApiError::new("encode_failed", format!("ffmpeg could not encode this: {why}")).status(500)
}

/// Ends the export unless told that all went well: an error, or the page
/// hanging up in the middle of a request.
struct AbortOnDrop<'a> {
    encodes: &'a Encodes,
    id: &'a str,
    armed: bool,
}

impl<'a> AbortOnDrop<'a> {
    fn new(encodes: &'a Encodes, id: &'a str) -> Self {
        Self { encodes, id, armed: true }
    }

    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for AbortOnDrop<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.encodes.abort(self.id);
        }
    }
}

fn check(request: &EncodeRequest) -> Result<()> {
    let bad = |what: &str| Err(ApiError::new("invalid_request", what));
    let size = 16..=16_384;
    if !size.contains(&request.width) || !size.contains(&request.height) {
        return bad("width and height go from 16 to 16384.");
    }
    let halved = request.format != FormatId::Prores4444;
    if halved && (!request.width.is_multiple_of(2) || !request.height.is_multiple_of(2)) {
        return bad("This format needs an even width and height.");
    }
    if !(request.fps >= 1.0 && request.fps <= 480.0) {
        return bad("fps goes from 1 to 480.");
    }
    if request.frames == 0 || request.frames > 100_000_000 {
        return bad("frames is the exact number of frames to come, at least one.");
    }
    Ok(())
}

fn wrong_size(frame: u64, left: u64) -> ApiError {
    ApiError::new(
        "wrong_frame_size",
        format!("A post is 1 to {left} whole frames of {frame} bytes each."),
    )
}

fn over() -> ApiError {
    ApiError::not_found("This export is over.")
}

pub fn interrupted() -> ApiError {
    ApiError::new("interrupted", "The connection closed before everything was sent.")
}

pub fn io_error(err: std::io::Error) -> ApiError {
    let code = match err.kind() {
        std::io::ErrorKind::StorageFull => "disk_full",
        _ => "io_error",
    };
    ApiError::new(code, format!("{err}.")).status(500)
}

/// Stream a request body into a file that must not exist yet, or is a draft.
pub async fn save(body: Body, path: &std::path::Path) -> Result<u64> {
    let mut file = tokio::fs::File::create(path).await.map_err(io_error)?;
    let mut body = body.into_data_stream();
    let mut size = 0;
    while let Some(chunk) = tokio::time::timeout(STALLED, body.next())
        .await
        .map_err(|_| ApiError::new("stalled", "The upload stopped."))?
    {
        let chunk = chunk.map_err(|_| interrupted())?;
        file.write_all(&chunk).await.map_err(io_error)?;
        size += chunk.len() as u64;
    }
    file.flush().await.map_err(io_error)?;
    Ok(size)
}

pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|_| Err(ApiError::internal("The operation failed.")))
}
