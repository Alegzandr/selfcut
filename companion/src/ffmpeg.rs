//! ffmpeg: finding it, and finding out what it can really do here.
//!
//! It is the user's own ffmpeg, never shipped: absent, native exports and
//! conversions say how to get it and everything else goes on.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::config::Config;
use crate::error::{ApiError, Result};
use crate::{log, platform};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FormatId {
    Prores422hq,
    Prores4444,
    DnxhrHq,
    H264Hw,
    HevcHw,
}

/// `NativeFormat` of the contract.
#[derive(Debug, Clone, Serialize)]
pub struct NativeFormat {
    pub id: FormatId,
    pub ext: &'static str,
    pub encoder: &'static str,
    pub hardware: bool,
}

#[derive(Debug, Clone)]
pub struct Found {
    pub path: PathBuf,
    pub version: String,
}

#[derive(Clone)]
pub struct Ffmpeg(Arc<Inner>);

struct Inner {
    asked: Option<PathBuf>,
    home: Option<PathBuf>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    found: Option<Found>,
    formats: Option<Vec<NativeFormat>>,
}

impl Ffmpeg {
    pub fn new(config: &Config) -> Self {
        Self(Arc::new(Inner {
            asked: config.ffmpeg.clone(),
            home: config.home.clone(),
            state: Mutex::default(),
        }))
    }

    /// The ffmpeg in use. Looked for again as long as there is none: installing
    /// it is what the user was just told to do.
    pub async fn find(&self) -> Option<Found> {
        self.locate(&mut *self.0.state.lock().await).await
    }

    async fn locate(&self, state: &mut State) -> Option<Found> {
        if state.found.as_ref().is_some_and(|found| found.path.is_file()) {
            return state.found.clone();
        }
        *state = State::default();
        for path in self.candidates() {
            if let Some(version) = version(&path).await {
                log!("ffmpeg {version}");
                state.found = Some(Found { path, version });
                break;
            }
        }
        state.found.clone()
    }

    pub async fn require(&self) -> Result<Found> {
        self.find().await.ok_or_else(|| {
            let how = if cfg!(windows) {
                "winget install ffmpeg"
            } else if cfg!(target_os = "macos") {
                "brew install ffmpeg"
            } else {
                "the ffmpeg package of your distribution"
            };
            ApiError::new(
                "ffmpeg_missing",
                format!(
                    "This needs ffmpeg, which was not found. Install it ({how}) and try again."
                ),
            )
            .status(503)
        })
    }

    /// The formats this machine really produces: each is tried on a few frames,
    /// because an encoder being compiled in says nothing about the hardware.
    /// The first call takes a second or two, the next ones nothing.
    pub async fn formats(&self) -> Vec<NativeFormat> {
        let mut state = self.0.state.lock().await;
        let Some(found) = self.locate(&mut state).await else { return Vec::new() };
        if let Some(formats) = &state.formats {
            return formats.clone();
        }
        let first = async |id: FormatId, encoders: &[&'static str]| {
            for encoder in encoders {
                if works(&found.path, id, encoder).await {
                    let hardware = matches!(id, FormatId::H264Hw | FormatId::HevcHw);
                    return Some(NativeFormat { id, ext: id.ext(), encoder, hardware });
                }
            }
            None
        };
        let (h264, hevc) = hardware_encoders();
        let probed = tokio::join!(
            first(FormatId::Prores422hq, &["prores_ks"]),
            first(FormatId::Prores4444, &["prores_ks"]),
            first(FormatId::DnxhrHq, &["dnxhd"]),
            first(FormatId::H264Hw, h264),
            first(FormatId::HevcHw, hevc),
        );
        let formats: Vec<_> =
            [probed.0, probed.1, probed.2, probed.3, probed.4].into_iter().flatten().collect();
        let names: Vec<_> = formats.iter().map(|format| format.encoder).collect();
        log!("native encoders: {}", names.join(" "));
        state.formats = Some(formats.clone());
        formats
    }

    fn candidates(&self) -> Vec<PathBuf> {
        if let Some(asked) = &self.0.asked {
            return vec![asked.clone()];
        }
        let exe = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let path = std::env::var_os("PATH").unwrap_or_default();
        // An app started from the desktop does not get the PATH of a shell, so
        // the places package managers use are looked at as well.
        let mut found: Vec<PathBuf> = Vec::new();
        let folders = std::env::split_paths(&path).chain(self.usual_folders());
        for folder in folders.filter(|folder| folder.is_absolute()) {
            let candidate = folder.join(exe);
            if candidate.is_file() && !found.contains(&candidate) {
                found.push(candidate);
            }
        }
        found
    }

    fn usual_folders(&self) -> Vec<PathBuf> {
        let home = self.0.home.clone().unwrap_or_default();
        if cfg!(windows) {
            let env = |name: &str| std::env::var_os(name).map(PathBuf::from).unwrap_or_default();
            vec![
                env("LOCALAPPDATA").join(r"Microsoft\WinGet\Links"),
                home.join(r"scoop\shims"),
                env("ProgramData").join(r"chocolatey\bin"),
                env("ProgramFiles").join(r"ffmpeg\bin"),
                PathBuf::from(format!(r"{}\ffmpeg\bin", env("SystemDrive").display())),
            ]
        } else {
            ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin", "/usr/bin", "/snap/bin"]
                .into_iter()
                .map(PathBuf::from)
                .chain([home.join(".local/bin"), home.join("bin")])
                .collect()
        }
    }
}

impl FormatId {
    pub fn ext(self) -> &'static str {
        match self {
            Self::H264Hw | Self::HevcHw => "mp4",
            _ => "mov",
        }
    }
}

/// Best first. The order only matters on a machine with two GPUs.
pub fn hardware_encoders() -> (&'static [&'static str], &'static [&'static str]) {
    if cfg!(target_os = "macos") {
        (&["h264_videotoolbox"], &["hevc_videotoolbox"])
    } else if cfg!(windows) {
        (&["h264_nvenc", "h264_qsv", "h264_amf"], &["hevc_nvenc", "hevc_qsv", "hevc_amf"])
    } else {
        (&["h264_nvenc", "h264_vaapi", "h264_qsv"], &["hevc_nvenc", "hevc_vaapi", "hevc_qsv"])
    }
}

async fn version(path: &Path) -> Option<String> {
    let output = run(path, ["-version"]).await?;
    let text = String::from_utf8_lossy(&output.stdout);
    let version = text.strip_prefix("ffmpeg version ")?.split_whitespace().next()?;
    Some(version.to_owned())
}

async fn works(ffmpeg: &Path, format: FormatId, encoder: &str) -> bool {
    let video = Video::new(format, encoder, 640, 360, 30.0, None);
    let mut args = Args::new();
    args.all(["-hide_banner", "-nostdin", "-loglevel", "error"]);
    args.all(&video.before_input);
    args.all(["-f", "lavfi", "-i", "color=c=gray:s=640x360:r=30:d=1,format=rgba"]);
    args.all(["-frames:v", "3"]).all(video.output_args()).all(["-f", "null", "-"]);
    run(ffmpeg, args.0).await.is_some_and(|output| output.status.success())
}

/// A short run, output and all. A driver that hangs counts as a failure.
async fn run<I>(ffmpeg: &Path, args: I) -> Option<std::process::Output>
where
    I: IntoIterator,
    I::Item: AsRef<std::ffi::OsStr>,
{
    let mut command = command(ffmpeg);
    command.args(args).stdin(Stdio::null());
    tokio::time::timeout(Duration::from_secs(15), command.output()).await.ok()?.ok()
}

/// Dropping its child kills it.
pub fn command(ffmpeg: &Path) -> Command {
    let mut command = Command::new(ffmpeg);
    command.kill_on_drop(true);
    platform::no_console(command.as_std_mut());
    command
}

/// Command line under construction. No shell ever sees it.
#[derive(Default)]
pub struct Args(pub Vec<OsString>);

impl Args {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn all<I>(&mut self, args: I) -> &mut Self
    where
        I: IntoIterator,
        I::Item: Into<OsString>,
    {
        self.0.extend(args.into_iter().map(Into::into));
        self
    }

    /// An input or output file. `file:` keeps a name that starts with a dash or
    /// contains a colon from being read as an option or a protocol.
    pub fn file(&mut self, path: &Path) -> &mut Self {
        let mut arg = OsString::from("file:");
        arg.push(path);
        self.0.push(arg);
        self
    }

    /// What must precede every input that came from somewhere else. ffmpeg goes
    /// by the content, whatever the name: a playlist or a manifest dressed as a
    /// video may neither make it open a URL nor another file of this machine.
    pub fn untrusted(&mut self) -> &mut Self {
        self.all(["-protocol_whitelist", "file,pipe", "-format_whitelist", CONTAINERS])
    }
}

/// The demuxers behind the extensions in `files.rs`, which all keep what they
/// play in one file. `image2` is what a picture opens with when its name says
/// so: at most it goes on to the next number in the same folder. ffmpeg ignores
/// the names a version does not know.
const CONTAINERS: &str = "mov,matroska,webm,mpegts,avi,asf,mpeg,mpegvideo,flv,mxf,ogg,mp3,wav,\
                          aac,flac,image2,png_pipe,jpeg_pipe,webp_pipe,gif,gif_pipe,bmp_pipe,\
                          svg_pipe";

/// How to feed and set up one video encoder.
pub struct Video {
    pub before_input: Vec<String>,
    /// From the source's pixels to what the encoder takes.
    pub format: &'static str,
    upload: &'static str,
    encoder: Vec<String>,
}

impl Video {
    pub fn new(
        format: FormatId,
        encoder: &str,
        width: u32,
        height: u32,
        fps: f64,
        bitrate: Option<u64>,
    ) -> Self {
        let mut video = Self {
            before_input: Vec::new(),
            format: "yuv420p",
            upload: "",
            encoder: vec!["-c:v".into(), encoder.into()],
        };
        let mut add = |args: &[&str]| video.encoder.extend(args.iter().map(|&arg| arg.into()));
        match format {
            FormatId::Prores422hq => {
                add(&["-profile:v", "3", "-vendor", "apl0"]);
                video.format = "yuv422p10le";
                return video;
            }
            FormatId::Prores4444 => {
                add(&["-profile:v", "4", "-vendor", "apl0", "-alpha_bits", "16"]);
                video.format = "yuva444p10le";
                return video;
            }
            FormatId::DnxhrHq => {
                add(&["-profile:v", "dnxhr_hq"]);
                video.format = "yuv422p";
                return video;
            }
            FormatId::H264Hw | FormatId::HevcHw => {}
        }
        let hevc = format == FormatId::HevcHw;
        // Hardware encoders need more bits than x264 for the same picture.
        let per_pixel = if hevc { 0.10 } else { 0.16 };
        let bitrate = bitrate
            .unwrap_or((f64::from(width) * f64::from(height) * fps * per_pixel) as u64)
            .clamp(500_000, 400_000_000);
        add(&["-b:v", &bitrate.to_string()]);
        add(&["-maxrate", &(bitrate * 3 / 2).to_string(), "-bufsize", &(bitrate * 2).to_string()]);
        // A keyframe a second: these files are scrubbed as often as they are played.
        add(&["-g", &(fps.round().max(1.0) as u32).to_string()]);
        if hevc {
            // Without this tag QuickTime does not recognize the stream.
            add(&["-tag:v", "hvc1"]);
        } else {
            add(&["-profile:v", "high"]);
        }
        match encoder.rsplit('_').next() {
            Some("nvenc") => add(&["-preset", "p5", "-rc", "vbr"]),
            Some("qsv") => {
                add(&["-preset", "slow"]);
                video.format = "nv12";
            }
            Some("amf") => {
                add(&["-quality", "quality"]);
                video.format = "nv12";
            }
            Some("vaapi") => {
                video.before_input = vec!["-vaapi_device".into(), render_node()];
                video.format = "nv12";
                video.upload = ",hwupload";
            }
            _ => {}
        }
        video
    }

    /// Full range RGB in, BT.709 limited range out, and labelled so: an untagged
    /// file is a guess for every player. The filter tags the frames, the options
    /// the stream; which of the two the container is written from depends on the
    /// ffmpeg version.
    pub fn output_args(&self) -> Vec<String> {
        let filter = format!(
            "scale=in_range=full:out_range=limited:out_color_matrix=bt709\
             :flags=bicubic+accurate_rnd+full_chroma_int,format={},{BT709}{}",
            self.format, self.upload
        );
        let mut args = vec!["-vf".into(), filter];
        args.extend(self.encoder.iter().cloned());
        args.extend(BT709_TAGS.map(String::from));
        args
    }

    /// The same encoder behind a filter chain of the caller's.
    pub fn output_args_after(&self, filter: &str) -> Vec<String> {
        let mut args =
            vec!["-vf".into(), format!("{filter},format={}{}", self.format, self.upload)];
        args.extend(self.encoder.iter().cloned());
        args
    }
}

const BT709: &str =
    "setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
const BT709_TAGS: [&str; 8] = [
    "-color_range",
    "tv",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-colorspace",
    "bt709",
];

fn render_node() -> String {
    let nodes = (128..136).map(|n| format!("/dev/dri/renderD{n}"));
    let mut nodes = nodes.filter(|node| Path::new(node).exists());
    nodes.next().unwrap_or_else(|| "/dev/dri/renderD128".into())
}

/// The frame rate as the exact fraction it stands for: 29.97 is 30000/1001, and
/// the difference is a frame of drift every half minute.
pub fn rate(fps: f64) -> String {
    let ntsc = (fps * 1.001).round();
    if (fps - ntsc / 1.001).abs() < 0.005 && (fps - fps.round()).abs() > 0.005 {
        format!("{ntsc:.0}000/1001")
    } else {
        format!("{:.0}/1000", fps * 1000.0)
    }
}

/// The end of what ffmpeg had to say, for an error message. The rest is dropped
/// as it comes, so a broken file cannot fill the memory with complaints.
pub async fn tail(stream: impl tokio::io::AsyncRead + Unpin) -> String {
    use tokio::io::AsyncReadExt;
    const KEEP: usize = 1_500;
    let mut stream = stream;
    let mut kept = Vec::new();
    let mut chunk = [0; 4096];
    while let Ok(read @ 1..) = stream.read(&mut chunk).await {
        kept.extend_from_slice(&chunk[..read]);
        if kept.len() > KEEP * 2 {
            kept.drain(..kept.len() - KEEP);
        }
    }
    let start = kept.len().saturating_sub(KEEP);
    String::from_utf8_lossy(&kept[start..]).trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rates_are_exact() {
        assert_eq!(rate(30.0), "30000/1000");
        assert_eq!(rate(29.97), "30000/1001");
        assert_eq!(rate(30000.0 / 1001.0), "30000/1001");
        assert_eq!(rate(23.976), "24000/1001");
        assert_eq!(rate(59.94), "60000/1001");
        assert_eq!(rate(24.0), "24000/1000");
        assert_eq!(rate(12.5), "12500/1000");
    }

    #[test]
    fn a_file_name_is_never_an_option_or_a_url() {
        let mut args = Args::new();
        args.file(Path::new("-y.mp4"));
        assert_eq!(args.0, ["file:-y.mp4"]);
    }

    #[test]
    fn format_ids_match_the_contract() {
        let ids = [
            FormatId::Prores422hq,
            FormatId::Prores4444,
            FormatId::DnxhrHq,
            FormatId::H264Hw,
            FormatId::HevcHw,
        ];
        let json = serde_json::to_string(&ids).unwrap();
        assert_eq!(json, r#"["prores422hq","prores4444","dnxhr_hq","h264_hw","hevc_hw"]"#);
    }

    #[tokio::test]
    async fn a_missing_ffmpeg_says_how_to_get_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = Config::isolated(dir.path());
        config.ffmpeg = Some(dir.path().join("nowhere"));
        let ffmpeg = Ffmpeg::new(&config);
        assert!(ffmpeg.formats().await.is_empty());
        let error = ffmpeg.require().await.unwrap_err();
        assert_eq!(error.code, "ffmpeg_missing");
        assert!(error.message.contains("Install"));
    }
}
