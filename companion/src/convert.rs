//! Turning what a browser cannot decode into what it can: H.264 and AAC in an
//! MP4 with its index first.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::Semaphore;
use tokio::task::AbortHandle;

use crate::app::Activity;
use crate::auth::{Owner, Page};
use crate::config::Config;
use crate::encode::{io_error, save};
use crate::error::{ApiError, Result};
use crate::ffmpeg::{Args, Ffmpeg, FormatId, NativeFormat, Video, command, tail};
use crate::files::clean_name;
use crate::log;
use crate::scratch::Scratch;
use crate::util::{lock, random_id};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Running,
    Done,
    Failed,
}

/// `ConvertStatus` of the contract.
#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub state: State,
    pub progress: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// Two saturate most machines; the rest wait their turn.
const PARALLEL: usize = 2;
/// A result nobody fetched any more. It is as large as the footage.
const KEPT: Duration = Duration::from_secs(60 * 60);

#[derive(Clone)]
pub struct Converts(Arc<Inner>);

struct Inner {
    state_dir: PathBuf,
    ffmpeg: Ffmpeg,
    activity: Activity,
    stall: Duration,
    turns: Arc<Semaphore>,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
}

pub struct Job {
    owner: Owner,
    scratch: Scratch,
    name: String,
    status: Mutex<Status>,
    seen: Mutex<Instant>,
    task: Mutex<Option<AbortHandle>>,
}

/// What `ffmpeg -i` says about a file, as far as a conversion cares.
#[derive(Debug, Default, PartialEq)]
struct Probe {
    seconds: Option<f64>,
    video: Option<Picture>,
    audio: bool,
}

#[derive(Debug, PartialEq)]
struct Picture {
    width: u32,
    height: u32,
    fps: f64,
}

impl Converts {
    pub fn new(config: &Config, ffmpeg: Ffmpeg, activity: Activity) -> Self {
        Self(Arc::new(Inner {
            state_dir: config.state_dir.clone(),
            ffmpeg,
            activity,
            stall: config.convert_stall,
            turns: Arc::new(Semaphore::new(PARALLEL)),
            jobs: Mutex::default(),
        }))
    }

    /// A file already on this machine.
    pub async fn from_path(&self, path: PathBuf, name: &str, owner: Owner) -> Result<String> {
        self.0.ffmpeg.require().await?;
        let scratch = Scratch::new(&self.0.state_dir).map_err(io_error)?;
        Ok(self.begin(path, name, scratch, owner))
    }

    /// A file only the browser has.
    pub async fn from_body(&self, body: Body, name: &str, owner: Owner) -> Result<String> {
        self.0.ffmpeg.require().await?;
        let _busy = self.0.activity.begin();
        let scratch = Scratch::new(&self.0.state_dir).map_err(io_error)?;
        let source = scratch.path().join("source");
        if save(body, &source).await? == 0 {
            return Err(ApiError::new("empty_file", "The file is empty."));
        }
        Ok(self.begin(source, name, scratch, owner))
    }

    fn begin(&self, source: PathBuf, name: &str, scratch: Scratch, owner: Owner) -> String {
        let stem = Path::new(name).file_stem().unwrap_or_default().to_string_lossy();
        let job = Arc::new(Job {
            owner,
            scratch,
            name: format!("{}.mp4", clean_name(&stem)),
            status: Mutex::new(Status {
                state: State::Running,
                progress: 0.0,
                error: None,
                name: None,
                size: None,
            }),
            seen: Mutex::new(Instant::now()),
            task: Mutex::default(),
        });
        let id = random_id();
        lock(&self.0.jobs).insert(id.clone(), job.clone());
        let (inner, running) = (self.0.clone(), job.clone());
        let task = tokio::spawn(async move {
            let _busy = inner.activity.begin();
            let _turn = inner.turns.acquire().await;
            let outcome = running.run(&inner.ffmpeg, &source, inner.stall).await;
            if source.starts_with(running.scratch.path()) {
                let _ = tokio::fs::remove_file(&source).await;
            }
            let mut status = lock(&running.status);
            match outcome {
                Ok(size) => {
                    log!("convert done: {size} bytes");
                    status.state = State::Done;
                    status.progress = 1.0;
                    status.name = Some(running.name.clone());
                    status.size = Some(size);
                }
                Err(error) => {
                    log!("convert failed: {}", error.code);
                    status.state = State::Failed;
                    status.error = Some(error.message);
                }
            }
        });
        *lock(&job.task) = Some(task.abort_handle());
        id
    }

    /// An id only means something to the browser it was given to.
    pub fn check(&self, id: &str, page: &Page) -> Result<()> {
        if self.job(id)?.owner.credential == page.credential { Ok(()) } else { Err(over()) }
    }

    fn job(&self, id: &str) -> Result<Arc<Job>> {
        let job = lock(&self.0.jobs).get(id).cloned();
        let job = job.ok_or_else(over)?;
        *lock(&job.seen) = Instant::now();
        Ok(job)
    }

    pub fn status(&self, id: &str) -> Result<Status> {
        Ok(lock(&self.job(id)?.status).clone())
    }

    /// The finished file and its name. Holding the job keeps the file.
    pub fn file(&self, id: &str) -> Result<(PathBuf, String, Arc<Job>)> {
        let job = self.job(id)?;
        if lock(&job.status).state != State::Done {
            return Err(ApiError::new("not_ready", "This conversion is not finished.").status(409));
        }
        Ok((job.output(), job.name.clone(), job))
    }

    pub fn cancel(&self, id: &str) {
        self.retain(|job_id, _| job_id != id);
    }

    pub fn cancel_of(&self, is_theirs: impl Fn(&Owner) -> bool) {
        self.retain(|_, job| !is_theirs(&job.owner));
    }

    pub fn expire(&self) {
        self.retain(|_, job| {
            lock(&job.status).state == State::Running || lock(&job.seen).elapsed() < KEPT
        });
    }

    fn retain(&self, keep: impl Fn(&str, &Job) -> bool) {
        lock(&self.0.jobs).retain(|id, job| {
            let kept = keep(id, job);
            if !kept && let Some(task) = lock(&job.task).take() {
                // Dropping the task drops ffmpeg's handle, which kills it, and
                // the job, which removes its folder.
                task.abort();
            }
            kept
        });
    }
}

impl Job {
    fn output(&self) -> PathBuf {
        self.scratch.path().join("converted.mp4")
    }

    async fn run(&self, ffmpeg: &Ffmpeg, source: &Path, stall: Duration) -> Result<u64> {
        let path = ffmpeg.require().await?.path;
        let probe = probe(&path, source).await?;
        if probe.video.is_none() && !probe.audio {
            return Err(ApiError::new(
                "no_streams",
                "ffmpeg finds neither picture nor sound in this file.",
            ));
        }
        let hardware = match &probe.video {
            Some(_) => {
                ffmpeg.formats().await.into_iter().find(|format| format.id == FormatId::H264Hw)
            }
            None => None,
        };
        // A hardware encoder has limits a probe on a small picture does not
        // meet (size, sessions in use), and software has none.
        let mut result = Err(ApiError::internal("Nothing ran."));
        for encoder in hardware.map(Some).into_iter().chain([None]) {
            let work = self.convert(&path, source, &probe, encoder.as_ref());
            // Dropped, the work takes its ffmpeg with it.
            result = tokio::select! {
                result = work => result,
                () = self.stalled(stall) => Err(ApiError::new(
                    "convert_stalled",
                    "The conversion was stopped: ffmpeg was no longer getting any further. \
                     The file may be damaged.",
                )),
            };
            if result.is_ok() || probe.video.is_none() {
                break;
            }
        }
        result?;
        Ok(tokio::fs::metadata(self.output()).await.map_err(io_error)?.len())
    }

    /// Resolves once nothing was written for `limit`. The file tells, and not
    /// the progress: that one says nothing for a source of unknown length, nor
    /// while a long film gets its index moved to the front.
    async fn stalled(&self, limit: Duration) {
        let mut last = None;
        let mut since = Instant::now();
        loop {
            tokio::time::sleep((limit / 10).min(Duration::from_secs(5))).await;
            let written = tokio::fs::metadata(self.output()).await.ok();
            let now = written.map(|file| (file.len(), file.modified().ok()));
            let progress = lock(&self.status).progress;
            if last != Some((now, progress)) {
                last = Some((now, progress));
                since = Instant::now();
            } else if since.elapsed() >= limit {
                return;
            }
        }
    }

    async fn convert(
        &self,
        ffmpeg: &Path,
        source: &Path,
        probe: &Probe,
        hardware: Option<&NativeFormat>,
    ) -> Result<()> {
        let mut args = Args::new();
        args.all(["-hide_banner", "-nostdin", "-loglevel", "error", "-nostats", "-y"]);
        args.all(["-progress", "pipe:1"]);
        // `V`, not `v`: the cover art of a song is not a film.
        let video = probe.video.as_ref().map(|picture| {
            // Dimensions stay, except for the odd pixel 4:2:0 has no room for.
            let filter = "scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=limited";
            let Some(format) = hardware else {
                let gop = picture.fps.round().clamp(1.0, 240.0) as u32;
                let args = format!(
                    "-map 0:V:0 -vf {filter},format=yuv420p -c:v libx264 -preset veryfast -crf 16 \
                     -g {gop} -color_range tv"
                );
                return (Vec::new(), args.split(' ').map(String::from).collect::<Vec<_>>());
            };
            let bitrate = f64::from(picture.width) * f64::from(picture.height) * picture.fps * 0.25;
            let video = Video::new(
                format.id,
                format.encoder,
                picture.width,
                picture.height,
                picture.fps,
                Some(bitrate as u64),
            );
            let mut args = vec!["-map".into(), "0:V:0".into()];
            args.extend(video.output_args_after(filter));
            args.extend(["-color_range".into(), "tv".into()]);
            (video.before_input, args)
        });
        if let Some((before_input, _)) = &video {
            args.all(before_input);
        }
        args.untrusted().all(["-i"]).file(source);
        if let Some((_, video)) = video {
            args.all(video);
        }
        args.all(["-map", "0:a?", "-c:a", "aac", "-b:a", "256k"]);
        args.all(["-map_metadata", "0", "-movflags", "+faststart", "-f", "mp4"]);
        args.file(&self.output());

        let mut child = command(ffmpeg)
            .args(args.0)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(io_error)?;
        let complaints = tokio::spawn(tail(child.stderr.take().expect("piped")));
        let mut lines = BufReader::new(child.stdout.take().expect("piped")).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(done) = line.strip_prefix("out_time_us=").and_then(|us| us.parse().ok())
                && let Some(seconds) = probe.seconds.filter(|&seconds| seconds > 0.0)
            {
                let done: f64 = done;
                // Never quite there: the index is still to be moved to the front.
                let progress = (done / 1e6 / seconds).clamp(0.0, 0.99);
                let mut status = lock(&self.status);
                status.progress = status.progress.max(progress);
            }
        }
        let status = child.wait().await.map_err(io_error)?;
        if status.success() {
            return Ok(());
        }
        let why = complaints.await.unwrap_or_default();
        Err(ApiError::new("convert_failed", format!("ffmpeg could not convert this file: {why}")))
    }
}

/// ffprobe would say this in JSON, but it is a second program that some
/// packages leave out, and these lines have not changed in a decade.
async fn probe(ffmpeg: &Path, source: &Path) -> Result<Probe> {
    let mut args = Args::new();
    args.all(["-hide_banner", "-nostdin"]).untrusted().all(["-i"]).file(source);
    let run = command(ffmpeg).args(args.0).stdin(Stdio::null()).output();
    let output = tokio::time::timeout(Duration::from_secs(60), run)
        .await
        .map_err(|_| ApiError::new("convert_failed", "ffmpeg cannot make sense of this file."))?
        .map_err(io_error)?;
    Ok(parse_probe(&String::from_utf8_lossy(&output.stderr)))
}

fn parse_probe(text: &str) -> Probe {
    let mut probe = Probe::default();
    // Only what is before "Output" or the tags of a chapter could confuse this,
    // and there is no output here.
    for line in text.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("Duration: ") {
            probe.seconds = rest.split(',').next().and_then(clock);
        } else if line.starts_with("Stream #") {
            if line.contains(": Audio: ") {
                probe.audio = true;
            } else if let Some((_, video)) = line.split_once(": Video: ")
                && !video.contains("(attached pic)")
                && probe.video.is_none()
            {
                probe.video = picture(video);
            }
        }
    }
    probe
}

fn clock(text: &str) -> Option<f64> {
    let mut parts = text.trim().split(':').map(|part| part.parse::<f64>().ok());
    let (h, m, s) = (parts.next()??, parts.next()??, parts.next()??);
    Some(h * 3600.0 + m * 60.0 + s)
}

/// "h264 (High), yuv420p(tv, bt709), 1920x1080 [SAR 1:1], 5000 kb/s, 29.97 fps, 30 tbr"
fn picture(text: &str) -> Option<Picture> {
    let fields = || text.split([',', ' ']).filter(|field| !field.is_empty());
    let (width, height) = fields().find_map(|field| {
        let (width, height) = field.split_once('x')?;
        // Not a codec tag such as 0x31637668.
        let (width, height) = (width.parse().ok()?, height.parse().ok()?);
        (width > 0 && height > 0).then_some((width, height))
    })?;
    let fps = |unit: &str| {
        let part = text.split(',').find_map(|part| part.trim().strip_suffix(unit))?;
        part.trim().parse::<f64>().ok().filter(|fps| (1.0..=480.0).contains(fps))
    };
    let fps = fps(" fps").or_else(|| fps(" tbr")).unwrap_or(30.0);
    Some(Picture { width, height, fps })
}

fn over() -> ApiError {
    ApiError::not_found("This conversion is over.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_ffmpeg_prints_is_understood() {
        let probe = parse_probe(
            "Input #0, mov,mp4, from 'file:a.mp4':
  Duration: 00:01:05.50, start: 0.000000, bitrate: 5000 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67, progressive), 3840x2160 [SAR 1:1 DAR 16:9], 50000 kb/s, 29.97 fps, 29.97 tbr, 600 tbn (default)
  Stream #0:1[0x2](und): Audio: ac3 (ac-3 / 0x332D6361), 48000 Hz, 5.1(side), fltp, 448 kb/s",
        );
        assert_eq!(probe.seconds, Some(65.5));
        assert_eq!(probe.video, Some(Picture { width: 3840, height: 2160, fps: 29.97 }));
        assert!(probe.audio);
    }

    #[test]
    fn cover_art_is_not_a_film() {
        let probe = parse_probe(
            "  Duration: N/A, bitrate: N/A
  Stream #0:0: Audio: mp3, 44100 Hz, stereo
  Stream #0:1: Video: mjpeg, yuvj420p(pc), 600x600, 90k tbr, 90k tbn (attached pic)",
        );
        assert_eq!(probe, Probe { seconds: None, video: None, audio: true });
        assert_eq!(parse_probe("a.txt: Invalid data found"), Probe::default());
    }
}
