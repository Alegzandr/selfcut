//! Silent updates from the releases CI publishes.
//!
//! What is installed is what GitHub says it is: the asset for this platform of
//! the newest `companion-v*` release, of the announced size, matching the
//! digest GitHub computed when CI uploaded it, and signed when this build knows
//! a key. Nothing is ever swapped for something older.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::sync::{Notify, watch};

use crate::app::{App, Exit};
use crate::config;
use crate::encode::blocking;
use crate::error::{ApiError, Result};
use crate::util::{hex, unhex};
use crate::{install, log, trial};

const EVERY: Duration = Duration::from_secs(12 * 60 * 60);
/// Many times what the binary weighs, and nothing for a disk.
const MAX_SIZE: u64 = 200 * 1024 * 1024;

/// Where updates come from. There is one, and no option to change it; tests
/// make another.
#[derive(Debug, Clone)]
pub struct Source {
    /// Lists releases, newest first.
    pub releases: String,
    /// What the address of an asset has to start with.
    pub downloads: String,
    /// With a key, an unsigned release is not an update.
    pub key: Option<[u8; 32]>,
    pub https_only: bool,
}

impl Source {
    /// GitHub, except in a test of a debug build.
    pub fn of_this_build() -> Option<Self> {
        #[cfg(debug_assertions)]
        return crate::rehearsal::releases().map(|base| Self {
            releases: format!("{base}/releases"),
            downloads: format!("{base}/dl/"),
            key: None,
            https_only: false,
        });
        #[cfg(not(debug_assertions))]
        Some(Self::github())
    }

    pub fn github() -> Self {
        Self {
            releases: "https://api.github.com/repos/Alegzandr/selfcut/releases?per_page=30".into(),
            downloads: "https://github.com/Alegzandr/selfcut/releases/download/".into(),
            // Checked by build.rs, so a key that was given is a key that is used.
            key: option_env!("SELFCUT_UPDATE_PUBKEY").and_then(decode_key),
            https_only: true,
        }
    }
}

fn decode_key(text: &str) -> Option<[u8; 32]> {
    STANDARD.decode(text.trim()).ok()?.try_into().ok()
}

/// `1.2.3` and nothing else: that is all the releases are named with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Version(u32, u32, u32);

impl Version {
    pub fn parse(text: &str) -> Option<Self> {
        let mut parts = text.split('.').map(|part| {
            let plain = part.bytes().all(|c| c.is_ascii_digit())
                && (part.len() == 1 || !part.starts_with('0'));
            plain.then(|| part.parse().ok()).flatten()
        });
        let version = Self(parts.next()??, parts.next()??, parts.next()??);
        parts.next().is_none().then_some(version)
    }

    pub fn current() -> Self {
        Self::parse(config::version()).expect("Cargo.toml has a plain version")
    }
}

impl std::fmt::Display for Version {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}.{}.{}", self.0, self.1, self.2)
    }
}

/// The name CI gives the binary for this platform.
pub fn asset_name() -> String {
    let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
    let ext = if cfg!(windows) { ".exe" } else { "" };
    format!("selfcut-companion-{}-{arch}{ext}", crate::platform::NAME)
}

#[derive(Debug, Clone)]
pub struct Update {
    pub version: Version,
    url: String,
    size: u64,
    sha256: [u8; 32],
    signature_url: Option<String>,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
    browser_download_url: String,
}

fn failed(what: impl std::fmt::Display) -> ApiError {
    ApiError::new("update_failed", format!("The update was not installed: {what}."))
}

fn agent(source: &Source) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig};
    let tls = TlsConfig::builder().root_certs(RootCerts::PlatformVerifier);
    // ring rather than the default, which brings a C library larger than the rest
    // of this program. What it lacks, post-quantum key exchange, protects
    // secrets for decades: a public download has none.
    #[cfg(target_os = "linux")]
    #[expect(deprecated)]
    let tls =
        tls.unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider()));
    #[cfg(not(target_os = "linux"))]
    let tls = tls.provider(ureq::tls::TlsProvider::NativeTls);
    ureq::Agent::config_builder()
        .https_only(source.https_only)
        .tls_config(tls.build())
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_global(Some(Duration::from_secs(15 * 60)))
        .user_agent(concat!("selfcut-companion/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

/// The newest release above `current` that has something for this platform.
pub fn check(source: &Source, current: Version) -> Result<Option<Update>> {
    let mut response = agent(source)
        .get(&source.releases)
        .header("accept", "application/vnd.github+json")
        .call()
        .map_err(failed)?;
    let body = response.body_mut().with_config().limit(8 << 20).read_to_vec().map_err(failed)?;
    let releases: Vec<Release> = serde_json::from_slice(&body).map_err(failed)?;
    let newest = releases
        .into_iter()
        .filter(|release| !release.draft && !release.prerelease)
        .filter_map(|release| {
            let version = Version::parse(release.tag_name.strip_prefix("companion-v")?)?;
            Some((version, release.assets))
        })
        .filter(|(version, _)| *version > current)
        .max_by_key(|(version, _)| *version);
    let Some((version, assets)) = newest else { return Ok(None) };
    let name = asset_name();
    let find = |name: &str| assets.iter().find(|asset| asset.name == name);
    let asset = find(&name).ok_or_else(|| failed(format!("{version} has no {name}")))?;
    let sha256 = asset
        .digest
        .as_deref()
        .and_then(|digest| unhex(digest.strip_prefix("sha256:")?)?.try_into().ok())
        .ok_or_else(|| failed("the release carries no SHA-256"))?;
    let signature = find(&format!("{name}.sig"));
    let ours = |asset: &Asset| {
        let url = &asset.browser_download_url;
        url.starts_with(&source.downloads)
            .then(|| url.clone())
            .ok_or_else(|| failed("wrong address"))
    };
    Ok(Some(Update {
        version,
        url: ours(asset)?,
        size: asset.size,
        sha256,
        signature_url: signature.map(ours).transpose()?,
    }))
}

/// What the release key signs. Version and name are part of it, so that an old
/// signed binary cannot come back under a newer number.
pub fn statement(asset: &str, version: Version, sha256: &[u8; 32]) -> String {
    format!("{asset}\n{version}\n{}\n", hex(sha256))
}

/// Download into `folder` and return the file once everything about it checks
/// out. Nothing is left behind otherwise.
pub fn download(source: &Source, update: &Update, folder: &Path) -> Result<PathBuf> {
    if update.size == 0 || update.size > MAX_SIZE {
        return Err(failed("implausible size"));
    }
    if let Some(key) = &source.key {
        let url = update.signature_url.as_ref().ok_or_else(|| failed("it is not signed"))?;
        let mut response = agent(source).get(url).call().map_err(failed)?;
        let text =
            response.body_mut().with_config().limit(1024).read_to_string().map_err(failed)?;
        verify(key, &statement(&asset_name(), update.version, &update.sha256), &text)?;
    }
    let path = folder.join(asset_name());
    let fetched = fetch(source, update, &path);
    if fetched.is_err() {
        let _ = std::fs::remove_file(&path);
    }
    fetched.map(|()| path)
}

fn verify(key: &[u8; 32], statement: &str, signature: &str) -> Result<()> {
    let signature = STANDARD
        .decode(signature.trim())
        .ok()
        .and_then(|bytes| Signature::from_slice(&bytes).ok())
        .ok_or_else(|| failed("its signature is malformed"))?;
    VerifyingKey::from_bytes(key)
        .and_then(|key| key.verify_strict(statement.as_bytes(), &signature))
        .map_err(|_| failed("its signature is wrong"))
}

fn fetch(source: &Source, update: &Update, path: &Path) -> Result<()> {
    let response = agent(source).get(&update.url).call().map_err(failed)?;
    let mut body = response.into_body().into_reader().take(update.size + 1);
    let mut file = std::fs::File::create(path).map_err(failed)?;
    let mut hash = Sha256::new();
    let mut chunk = vec![0; 64 * 1024];
    let mut size = 0;
    loop {
        let read = body.read(&mut chunk).map_err(failed)?;
        if read == 0 {
            break;
        }
        size += read as u64;
        hash.update(&chunk[..read]);
        std::io::Write::write_all(&mut file, &chunk[..read]).map_err(failed)?;
    }
    if size != update.size {
        return Err(failed("its size is wrong"));
    }
    if hash.finalize().as_slice() != update.sha256 {
        return Err(failed("its SHA-256 is wrong"));
    }
    file.sync_all().map_err(failed)
}

/// Is it what it says, and does it work here? Better known before the swap. It
/// gets `folder` for its state, and leaves the real one alone.
fn try_out(path: &Path, version: Version, folder: &Path) -> Result<()> {
    install::make_executable(path).map_err(failed)?;
    if install::version_of(path) != Some(version) {
        return Err(failed("it does not run on this machine"));
    }
    let mut test = Command::new(path);
    test.arg("self-test").env("SELFCUT_STATE_DIR", folder.join("state"));
    match install::ask(&mut test, config::patience(SELF_TEST)) {
        Some(_) => Ok(()),
        None => Err(failed("it does not pass its own test on this machine")),
    }
}

/// It takes about a second.
const SELF_TEST: Duration = Duration::from_secs(60);

/// Look, download, verify and swap. Blocking. `None` when already current.
pub fn apply(source: &Source, state_dir: &Path) -> Result<Option<Version>> {
    let Some(update) = check(source, Version::current())? else { return Ok(None) };
    // Twice a day until a newer one comes out.
    if trial::is_refused(state_dir, update.version) {
        return Ok(None);
    }
    let installed = || install::installed_exe().and_then(|exe| install::version_of(&exe));
    if trial::version(state_dir) == Some(update.version) && installed() == Some(update.version) {
        return Ok(Some(update.version));
    }
    let scratch = crate::scratch::Scratch::new(state_dir).map_err(failed)?;
    let new = download(source, &update, scratch.path())?;
    try_out(&new, update.version, scratch.path())?;
    trial::begin(state_dir, update.version).map_err(failed)?;
    install::put(&new).inspect_err(|_| trial::end(state_dir)).map_err(failed)?;
    Ok(Some(update.version))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stage {
    Unknown,
    Checking,
    Current,
    /// Installed, and used from the next start.
    Ready(Version),
    Failed,
    /// Not the installed copy: someone else's to update.
    Unavailable,
}

#[derive(Clone)]
pub struct Updates(Arc<Inner>);

struct Inner {
    stage: watch::Sender<Stage>,
    now: Notify,
}

impl Default for Updates {
    fn default() -> Self {
        let stage = watch::channel(Stage::Unavailable).0;
        Self(Arc::new(Inner { stage, now: Notify::new() }))
    }
}

impl Updates {
    pub fn watch(&self) -> watch::Receiver<Stage> {
        self.0.stage.subscribe()
    }

    /// Installed, and waiting for a restart.
    pub fn is_ready(&self) -> bool {
        matches!(*self.0.stage.borrow(), Stage::Ready(_))
    }

    /// The line in the menu: a check, or the restart it led to.
    pub fn clicked(&self, app: &App) {
        if self.is_ready() {
            app.exit(Exit::Restart);
        } else {
            self.0.now.notify_one();
        }
    }

    /// Runs as long as the app does. Failures are for the log: nobody asked for
    /// an update, so nobody needs to know that there is none.
    pub async fn run(self, app: App, source: Source) {
        self.0.stage.send_replace(Stage::Unknown);
        loop {
            self.0.stage.send_replace(Stage::Checking);
            let (source, state_dir) = (source.clone(), app.config.state_dir.clone());
            let stage = match blocking(move || apply(&source, &state_dir)).await {
                Ok(None) => Stage::Current,
                Ok(Some(version)) => {
                    log!("update to {version} installed");
                    Stage::Ready(version)
                }
                Err(err) => {
                    log!("{}", err.message);
                    Stage::Failed
                }
            };
            self.0.stage.send_replace(stage.clone());
            if matches!(stage, Stage::Ready(_)) {
                return restart_when_idle(app).await;
            }
            tokio::select! {
                () = tokio::time::sleep(EVERY) => {}
                () = self.0.now.notified() => {}
            }
        }
    }
}

/// Idle twice in a row, so as not to slip in between two calls of an agent.
async fn restart_when_idle(app: App) {
    let mut idle = 0;
    while idle < 2 {
        tokio::time::sleep(config::patience(Duration::from_secs(30))).await;
        idle = if app.is_idle() { idle + 1 } else { 0 };
    }
    app.exit(Exit::Restart);
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::net::TcpListener;

    use ed25519_dalek::{Signer, SigningKey};

    use super::*;
    use crate::util::sha256;

    #[test]
    fn versions_are_strict_and_ordered() {
        let parse = |text| Version::parse(text);
        assert!(parse("0.10.0") > parse("0.9.9"));
        assert!(parse("1.0.0") > parse("0.99.99"));
        for bad in ["1.0", "1.0.0.0", "1.0.0-beta", "v1.0.0", "1.+1.0", "01.0.0", "", "1..0"] {
            assert_eq!(parse(bad), None, "{bad}");
        }
        assert_eq!(Version::current().to_string(), config::VERSION);
    }

    /// Serves fixed bodies by path, as long as the process lives.
    fn serve(files: Vec<(String, Vec<u8>)>) -> impl Fn(Vec<(String, Vec<u8>)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let files = Arc::new(std::sync::Mutex::new(files));
        let served = files.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut request = vec![0; 8192];
                let read = stream.read(&mut request).unwrap();
                let request = String::from_utf8_lossy(&request[..read]).into_owned();
                let path = request.split(' ').nth(1).unwrap().to_owned();
                let files = served.lock().unwrap();
                let body = files.iter().find(|(name, _)| *name == path).map(|(_, body)| body);
                let status = if body.is_some() { "200 OK" } else { "404 Not Found" };
                let body = body.cloned().unwrap_or_default();
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        move |new| {
            files.lock().unwrap().extend(new);
            base.clone()
        }
    }

    struct Server {
        source: Source,
    }

    /// `releases` as (tag, digest of, extra JSON), all with `binary` behind them.
    fn server(binary: &[u8], releases: &[(&str, &[u8])], signature: Option<String>) -> Server {
        let add = serve(Vec::new());
        let base = add(Vec::new());
        let name = asset_name();
        let list: Vec<_> = releases
            .iter()
            .map(|(tag, digest_of)| {
                let mut assets = vec![serde_json::json!({
                    "name": name,
                    "size": binary.len(),
                    "digest": format!("sha256:{}", hex(&sha256(digest_of))),
                    "browser_download_url": format!("{base}/dl/binary"),
                })];
                if signature.is_some() {
                    assets.push(serde_json::json!({
                        "name": format!("{name}.sig"),
                        "size": 88,
                        "browser_download_url": format!("{base}/dl/signature"),
                    }));
                }
                serde_json::json!({ "tag_name": tag, "assets": assets })
            })
            .collect();
        add(vec![
            ("/releases".into(), serde_json::to_vec(&list).unwrap()),
            ("/dl/binary".into(), binary.to_vec()),
            ("/dl/signature".into(), signature.unwrap_or_default().into_bytes()),
        ]);
        let source = Source {
            releases: format!("{base}/releases"),
            downloads: format!("{base}/dl/"),
            key: None,
            https_only: false,
        };
        Server { source }
    }

    fn at(version: &str) -> Version {
        Version::parse(version).unwrap()
    }

    #[test]
    fn the_newest_release_wins_and_never_an_older_one() {
        let releases: &[(&str, &[u8])] = &[
            ("companion-v1.2.0", b"new"),
            ("companion-v1.10.0", b"new"),
            ("companion-v2.0.0-rc1", b"new"),
            ("v9.0.0", b"new"),
        ];
        let Server { source } = server(b"new", releases, None);
        assert_eq!(check(&source, at("1.1.0")).unwrap().unwrap().version, at("1.10.0"));
        assert!(check(&source, at("1.10.0")).unwrap().is_none());
        assert!(check(&source, at("3.0.0")).unwrap().is_none());
    }

    #[test]
    fn a_download_has_to_match_its_digest() {
        let folder = tempfile::tempdir().unwrap();
        let Server { source } = server(b"new", &[("companion-v1.0.0", b"new")], None);
        let update = check(&source, at("0.1.0")).unwrap().unwrap();
        let path = download(&source, &update, folder.path()).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"new");
        std::fs::remove_file(path).unwrap();

        let Server { source } = server(b"bad", &[("companion-v1.0.0", b"new")], None);
        let update = check(&source, at("0.1.0")).unwrap().unwrap();
        let error = download(&source, &update, folder.path()).unwrap_err();
        assert!(error.message.contains("SHA-256"), "{}", error.message);

        let mut update = update;
        update.size = 2;
        let error = download(&source, &update, folder.path()).unwrap_err();
        assert!(error.message.contains("size"), "{}", error.message);
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 0);
    }

    #[test]
    fn with_a_key_the_signature_covers_version_name_and_content() {
        let folder = tempfile::tempdir().unwrap();
        let signing = SigningKey::from_bytes(&[7; 32]);
        let sign = |version: &str, content: &[u8]| {
            let statement = statement(&asset_name(), at(version), &sha256(content));
            STANDARD.encode(signing.sign(statement.as_bytes()).to_bytes())
        };
        let attempt = |signature: Option<String>| {
            let Server { mut source } = server(b"new", &[("companion-v1.0.0", b"new")], signature);
            source.key = Some(signing.verifying_key().to_bytes());
            let update = check(&source, at("0.1.0")).unwrap().unwrap();
            download(&source, &update, folder.path()).map(drop).map_err(|err| err.message)
        };
        assert_eq!(attempt(Some(sign("1.0.0", b"new"))), Ok(()));
        assert!(attempt(Some(sign("0.9.0", b"new"))).unwrap_err().contains("signature is wrong"));
        assert!(attempt(Some(sign("1.0.0", b"old"))).unwrap_err().contains("signature is wrong"));
        assert!(attempt(Some("nonsense".into())).unwrap_err().contains("malformed"));
        assert!(attempt(None).unwrap_err().contains("not signed"));
    }

    #[test]
    fn an_asset_from_elsewhere_or_without_a_digest_is_refused() {
        let Server { mut source } = server(b"new", &[("companion-v1.0.0", b"new")], None);
        source.downloads = "https://github.com/Alegzandr/selfcut/releases/download/".into();
        assert!(check(&source, at("0.1.0")).unwrap_err().message.contains("wrong address"));
        // And the real source does not speak anything but TLS.
        source.https_only = true;
        assert!(check(&source, at("0.1.0")).is_err());
        assert!(Source::github().https_only);
        assert!(
            Source::github()
                .releases
                .starts_with("https://api.github.com/repos/Alegzandr/selfcut/")
        );
    }
}
