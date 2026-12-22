//! Who may ask for what. Three credentials that never stand in for one another:
//! page tokens, tickets, and the agent secret.

use std::collections::VecDeque;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::error::{ApiError, Result};
use crate::hub::{CredentialId, Role};
use crate::log;
use crate::proof::{self, Key, matches};
use crate::util::{Hash, lock, now_ms, random_token, same, sha256, write_private};

/// From the click on the link to the page posting the same code.
const CODE_LIFE: Duration = Duration::from_secs(120);
const TICKET_LIFE: Duration = Duration::from_secs(30);

/// Five wrong codes in a minute close pairing for the next one.
const MAX_WRONG: usize = 5;
const LOCKOUT: Duration = Duration::from_secs(60);

/// A browser that pairs again gets a new token and never says so, hence a limit.
const MAX_PAIRINGS: usize = 32;

#[derive(Clone)]
pub struct Auth(Arc<Inner>);

struct Inner {
    store: PathBuf,
    secret: Hash,
    pair_wait: Duration,
    state: Mutex<State>,
    /// Bumped when a link brings a code, for the requests waiting for it.
    codes_changed: watch::Sender<()>,
}

#[derive(Default)]
struct State {
    next_id: u64,
    pages: Vec<PageCredential>,
    codes: Vec<(Hash, Instant)>,
    wrong: VecDeque<Instant>,
    engine_tickets: Vec<(Hash, Instant)>,
    session_tickets: Vec<(Hash, Instant, Page)>,
}

struct PageCredential {
    id: CredentialId,
    hash: Hash,
    origin: String,
    role: Role,
    created: i64,
}

/// An authenticated page, whichever way it got in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub credential: CredentialId,
    pub role: Role,
    pub origin: String,
    /// Which of the pages sharing the token this is, by its own account.
    pub session: String,
}

/// Whose an encode or a conversion is. The token, with the id the page chose for
/// itself: that one is no credential, and never counts without the first.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Owner {
    pub credential: CredentialId,
    pub session: String,
}

impl Page {
    pub fn owner(&self) -> Owner {
        Owner { credential: self.credential, session: self.session.clone() }
    }
}

/// What a page says to be paired: that it knows the code, not the code.
#[derive(Debug, Clone, Deserialize)]
pub struct PairRequest {
    pub id: String,
    pub nonce: String,
    pub proof: String,
}

#[derive(Debug, Serialize)]
pub struct Paired {
    pub token: String,
    pub proof: String,
}

enum Taken {
    Yes(Hash),
    NotYet,
    Forged,
}

/// What is kept on disk of a pairing: nothing that opens anything.
#[derive(Serialize, Deserialize)]
struct Stored {
    #[serde(with = "hash_hex")]
    hash: Hash,
    origin: String,
    created: i64,
}

impl Auth {
    pub fn new(state_dir: &Path, secret: &str, pair_wait: Duration) -> Self {
        let store = state_dir.join("pairings.json");
        let stored: Vec<Stored> = std::fs::read(&store)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let mut state = State::default();
        for Stored { hash, origin, created } in stored {
            state.add(hash, origin, Role::Tab, created);
        }
        Self(Arc::new(Inner {
            store,
            secret: sha256(secret),
            pair_wait,
            state: Mutex::new(state),
            codes_changed: watch::channel(()).0,
        }))
    }

    pub fn is_agent(&self, secret: &str) -> bool {
        same(&sha256(secret), &self.0.secret)
    }

    /// The page behind a token, used from the origin it was given to. Browsers
    /// leave `Origin` out of same-origin GETs, which only the Companion's own
    /// pages can make.
    pub fn page(&self, token: &str, origin: Option<&str>, own: &[String; 2]) -> Option<Page> {
        let hash = sha256(token);
        let state = lock(&self.0.state);
        // Every entry is compared, whichever matches.
        let found = state
            .pages
            .iter()
            .fold(None, |found, page| if same(&page.hash, &hash) { Some(page) } else { found })?;
        let allowed = match origin {
            Some(origin) => origin == found.origin,
            None => own.contains(&found.origin),
        };
        allowed.then(|| found.page())
    }

    /// A `selfcut://pair` link arrived: its code is good once, for two minutes.
    pub fn expect_code(&self, code: &str) -> Result<()> {
        if !is_token(code) {
            return Err(ApiError::new("invalid_link", "This link carries no valid pairing code."));
        }
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        state.codes.retain(|(_, until)| *until > now);
        // A page that opens links in a loop must not crowd out memory.
        if state.codes.len() >= 16 {
            state.codes.remove(0);
        }
        state.codes.push((sha256(code), now + CODE_LIFE));
        drop(state);
        self.0.codes_changed.send_replace(());
        Ok(())
    }

    /// Exchange the knowledge of a code for a token, and prove to know it too.
    /// `port` is ours, never the one the page says. The page usually posts
    /// before the user has let the browser open the link, so this waits for the
    /// link a while rather than count every early question as a wrong code.
    pub async fn pair(&self, ask: &PairRequest, origin: &str, port: u16) -> Result<Paired> {
        self.check_lockout()?;
        if !is_token(&ask.id) || !is_token(&ask.nonce) {
            return Err(self.wrong_code());
        }
        let mut changed = self.0.codes_changed.subscribe();
        let deadline = tokio::time::Instant::now() + self.0.pair_wait;
        let hash = loop {
            match self.take_code(ask, port) {
                Taken::Yes(hash) => break hash,
                // The code stays good: whoever saw the page's question may
                // repeat its id, and must not use the code up with it.
                Taken::Forged => return Err(self.wrong_code()),
                Taken::NotYet => {}
            }
            if tokio::time::timeout_at(deadline, changed.changed()).await.is_err() {
                return Err(self.wrong_code());
            }
        };
        let token = random_token();
        let mut state = lock(&self.0.state);
        state.add(sha256(&token), origin.to_owned(), Role::Tab, now_ms());
        self.save(&mut state)
            .map_err(|err| ApiError::internal(format!("The pairing cannot be saved: {err}.")))?;
        log!("paired with {origin}");
        let proof = proof::encode(&Key(&hash).pair_server(port, &ask.nonce, &token));
        Ok(Paired { token, proof })
    }

    fn take_code(&self, ask: &PairRequest, port: u16) -> Taken {
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        state.codes.retain(|(_, until)| *until > now);
        let meant = state.codes.iter().position(|(code, _)| matches(&Key(code).id(), &ask.id));
        let Some(at) = meant else { return Taken::NotYet };
        let code = state.codes[at].0;
        if !matches(&Key(&code).pair_client(port, &ask.nonce), &ask.proof) {
            return Taken::Forged;
        }
        state.codes.remove(at);
        Taken::Yes(code)
    }

    /// Shows that this is the Companion that knows the secret behind `id`: the
    /// token of a page at `origin`, or without one the agent secret. Says
    /// nothing else, and costs next to nothing.
    pub fn prove(&self, id: &str, nonce: &str, origin: Option<&str>, port: u16) -> Result<String> {
        let unknown = || ApiError::new("unknown", "Nothing here goes by this id.").status(404);
        if !is_token(id) || !is_token(nonce) {
            return Err(unknown());
        }
        let state = lock(&self.0.state);
        let known: Vec<&Hash> = match origin {
            Some(origin) => {
                let pages = state.pages.iter().filter(|page| page.origin == origin);
                pages.map(|page| &page.hash).collect()
            }
            None => vec![&self.0.secret],
        };
        // Every entry is compared, whichever matches.
        let found = known.into_iter().fold(None, |found, hash| {
            if matches(&Key(hash).id(), id) { Some(hash) } else { found }
        });
        Ok(proof::encode(&Key(found.ok_or_else(unknown)?).prove(port, nonce)))
    }

    fn check_lockout(&self) -> Result<()> {
        let mut state = lock(&self.0.state);
        while state.wrong.front().is_some_and(|at| at.elapsed() > LOCKOUT) {
            state.wrong.pop_front();
        }
        if state.wrong.len() >= MAX_WRONG {
            return Err(ApiError::new(
                "pairing_locked",
                "Too many wrong pairing codes. Try again in a minute.",
            )
            .status(429));
        }
        Ok(())
    }

    fn wrong_code(&self) -> ApiError {
        lock(&self.0.state).wrong.push_back(Instant::now());
        ApiError::new(
            "wrong_code",
            "This pairing code was not confirmed. Allow the browser to open the Companion.",
        )
        .status(403)
    }

    /// For the page the Companion is about to open itself.
    pub fn engine_ticket(&self) -> String {
        let ticket = random_token();
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        state.engine_tickets.retain(|(_, until)| *until > now);
        state.engine_tickets.push((sha256(&ticket), now + TICKET_LIFE));
        ticket
    }

    /// Exchange it for a token that lives as long as this process. One engine
    /// at a time: the token of the one before is dropped.
    pub fn enter_engine(&self, ticket: &str, origin: &str) -> Result<String> {
        let hash = sha256(ticket);
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        let position = state
            .engine_tickets
            .iter()
            .position(|(known, until)| same(known, &hash) && *until > now)
            .ok_or_else(unauthorized)?;
        state.engine_tickets.remove(position);
        state.pages.retain(|page| page.role != Role::Engine);
        let token = random_token();
        state.add(sha256(&token), origin.to_owned(), Role::Engine, now_ms());
        Ok(token)
    }

    /// For the WebSocket: browsers put no header on it, and a token in its URL
    /// or subprotocol would be one more place for it to leak from.
    pub fn session_ticket(&self, page: Page) -> String {
        let ticket = random_token();
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        state.session_tickets.retain(|(_, until, _)| *until > now);
        state.session_tickets.push((sha256(&ticket), now + TICKET_LIFE, page));
        ticket
    }

    pub fn enter_session(&self, ticket: &str, origin: &str) -> Result<Page> {
        let hash = sha256(ticket);
        let mut state = lock(&self.0.state);
        let now = Instant::now();
        let position = state
            .session_tickets
            .iter()
            .position(|(known, until, page)| {
                same(known, &hash) && *until > now && page.origin == origin
            })
            .ok_or_else(unauthorized)?;
        let (_, _, page) = state.session_tickets.remove(position);
        // Revoked in the thirty seconds between the two.
        if !state.pages.iter().any(|known| known.id == page.credential) {
            return Err(unauthorized());
        }
        Ok(page)
    }

    pub fn forget(&self, credential: CredentialId) -> Result<()> {
        let mut state = lock(&self.0.state);
        state.pages.retain(|page| page.id != credential);
        self.save(&mut state).map_err(|err| {
            ApiError::internal(format!("The pairing is forgotten until the next start: {err}."))
        })
    }

    /// Forget every browser. Returns the credentials that just stopped working.
    pub fn forget_all(&self) -> Vec<CredentialId> {
        let mut state = lock(&self.0.state);
        let tabs = state.pages.iter().filter(|page| page.role == Role::Tab);
        let gone = tabs.map(|page| page.id).collect();
        state.pages.retain(|page| page.role != Role::Tab);
        state.codes.clear();
        if let Err(err) = self.save(&mut state) {
            log!("pairings not saved: {err}");
        }
        gone
    }

    pub fn paired(&self) -> usize {
        lock(&self.0.state).pages.iter().filter(|page| page.role == Role::Tab).count()
    }

    fn save(&self, state: &mut State) -> io::Result<()> {
        let tabs = state.pages.iter().filter(|page| page.role == Role::Tab);
        let stored: Vec<_> = tabs
            .map(|page| Stored {
                hash: page.hash,
                origin: page.origin.clone(),
                created: page.created,
            })
            .collect();
        write_private(&self.0.store, &serde_json::to_vec(&stored)?)
    }
}

impl State {
    fn add(&mut self, hash: Hash, origin: String, role: Role, created: i64) {
        self.next_id += 1;
        let id = CredentialId(self.next_id);
        self.pages.push(PageCredential { id, hash, origin, role, created });
        if self.pages.iter().filter(|page| page.role == Role::Tab).count() > MAX_PAIRINGS
            && let Some(oldest) = self.pages.iter().position(|page| page.role == Role::Tab)
        {
            self.pages.remove(oldest);
        }
    }
}

impl PageCredential {
    fn page(&self) -> Page {
        Page {
            credential: self.id,
            role: self.role,
            origin: self.origin.clone(),
            session: String::new(),
        }
    }
}

/// 32 bytes of unpadded base64url, which is how every one of ours is written.
fn is_token(text: &str) -> bool {
    text.len() == 43 && text.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

pub fn unauthorized() -> ApiError {
    ApiError::new("unauthorized", "This needs a credential the Companion knows.").status(401)
}

mod hash_hex {
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    use crate::util::{Hash, hex};

    pub fn serialize<S: Serializer>(hash: &Hash, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&hex(hash))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Hash, D::Error> {
        let text = String::deserialize(deserializer)?;
        crate::util::unhex(&text)
            .and_then(|bytes| bytes.try_into().ok())
            .ok_or_else(|| D::Error::custom("not a SHA-256"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EDITOR: &str = "https://editor.example";
    const OTHER: &str = "https://other.example";

    fn auth(dir: &Path) -> Auth {
        Auth::new(dir, "secret", Duration::from_millis(50))
    }

    const PORT: u16 = 47811;

    /// What a page that knows `code` posts to `port`.
    fn ask(code: &str, port: u16) -> PairRequest {
        let (hash, nonce) = (sha256(code), random_token());
        let key = Key(&hash);
        let proof = proof::encode(&key.pair_client(port, &nonce));
        PairRequest { id: proof::encode(&key.id()), nonce, proof }
    }

    fn own() -> [String; 2] {
        ["http://127.0.0.1:1".into(), "http://localhost:1".into()]
    }

    #[tokio::test]
    async fn a_code_pairs_once_and_its_token_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let first = auth(dir.path());
        let code = random_token();
        first.expect_code(&code).unwrap();
        let request = ask(&code, PORT);
        let Paired { token, proof } = first.pair(&request, EDITOR, PORT).await.unwrap();
        let expected = Key(&sha256(&code)).pair_server(PORT, &request.nonce, &token);
        assert_eq!(proof, proof::encode(&expected));
        let again = first.pair(&ask(&code, PORT), EDITOR, PORT).await;
        assert_eq!(again.unwrap_err().code, "wrong_code");

        let auth = auth(dir.path());
        let page = auth.page(&token, Some(EDITOR), &own()).unwrap();
        assert_eq!(page.role, Role::Tab);
        assert!(auth.page(&token, Some(OTHER), &own()).is_none());
        assert!(auth.page(&token, None, &own()).is_none());
        assert!(!auth.is_agent(&token));
        assert!(auth.page("secret", Some(EDITOR), &own()).is_none());
        let stored = std::fs::read_to_string(dir.path().join("pairings.json")).unwrap();
        assert!(!stored.contains(&token));

        auth.forget(page.credential).unwrap();
        assert!(auth.page(&token, Some(EDITOR), &own()).is_none());
        assert!(super::tests::auth(dir.path()).page(&token, Some(EDITOR), &own()).is_none());
    }

    #[tokio::test]
    async fn a_page_may_ask_before_the_link_arrives() {
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::new(dir.path(), "s", Duration::from_secs(5));
        let code = random_token();
        let asking = tokio::spawn({
            let (auth, code) = (auth.clone(), code.clone());
            async move { auth.pair(&ask(&code, PORT), EDITOR, PORT).await }
        });
        tokio::time::sleep(Duration::from_millis(30)).await;
        auth.expect_code(&random_token()).unwrap();
        auth.expect_code(&code).unwrap();
        assert!(asking.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn wrong_codes_lock_pairing() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        for _ in 0..MAX_WRONG {
            let short = PairRequest { id: "short".into(), ..ask("short", PORT) };
            assert_eq!(auth.pair(&short, EDITOR, PORT).await.unwrap_err().code, "wrong_code");
        }
        let code = random_token();
        auth.expect_code(&code).unwrap();
        let late = auth.pair(&ask(&code, PORT), EDITOR, PORT).await;
        assert_eq!(late.unwrap_err().code, "pairing_locked");
    }

    #[tokio::test]
    async fn a_question_overheard_on_another_port_is_worth_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let code = random_token();
        auth.expect_code(&code).unwrap();
        // What a program squatting the port next to ours was asked, sent on.
        let overheard = ask(&code, PORT + 1);
        let relayed = auth.pair(&overheard, EDITOR, PORT).await;
        assert_eq!(relayed.unwrap_err().code, "wrong_code");
        assert!(auth.pair(&ask(&code, PORT), EDITOR, PORT).await.is_ok());
    }

    #[tokio::test]
    async fn it_proves_each_secret_to_its_holder_only() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let code = random_token();
        auth.expect_code(&code).unwrap();
        let token = auth.pair(&ask(&code, PORT), EDITOR, PORT).await.unwrap().token;
        let nonce = random_token();
        let id = |secret: &str| proof::encode(&Key(&sha256(secret)).id());
        let prove = |secret: &str, origin| auth.prove(&id(secret), &nonce, origin, PORT);
        let expected = |secret: &str| proof::encode(&Key(&sha256(secret)).prove(PORT, &nonce));
        assert_eq!(prove(&token, Some(EDITOR)).unwrap(), expected(&token));
        assert_eq!(prove("secret", None).unwrap(), expected("secret"));
        for (secret, origin) in [
            (&*token, Some(OTHER)),
            (&*token, None),
            ("secret", Some(EDITOR)),
            (&*random_token(), Some(EDITOR)),
        ] {
            let error = prove(secret, origin).unwrap_err();
            assert_eq!((&*error.code, error.status), ("unknown", 404));
        }
        // Asking wrong, however often, does not keep a page from pairing.
        for _ in 0..50 {
            assert!(auth.prove("x", &nonce, None, PORT).is_err());
        }
        auth.expect_code(&code).unwrap();
        assert!(auth.pair(&ask(&code, PORT), EDITOR, PORT).await.is_ok());
    }

    #[test]
    fn tickets_work_once_from_where_they_were_given() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let own = own();
        let ticket = auth.engine_ticket();
        assert!(auth.enter_engine("nope", &own[0]).is_err());
        let token = auth.enter_engine(&ticket, &own[0]).unwrap();
        assert!(auth.enter_engine(&ticket, &own[0]).is_err());
        let page = auth.page(&token, None, &own).unwrap();
        assert_eq!(page.role, Role::Engine);

        let session = auth.session_ticket(page.clone());
        assert!(auth.enter_session(&session, EDITOR).is_err());
        assert_eq!(auth.enter_session(&session, &own[0]).unwrap(), page);
        assert!(auth.enter_session(&session, &own[0]).is_err());

        // A new engine takes the place of the old one, and nothing of it stays.
        let late = auth.session_ticket(page);
        auth.enter_engine(&auth.engine_ticket(), &own[0]).unwrap();
        assert!(auth.page(&token, None, &own).is_none());
        assert!(auth.enter_session(&late, &own[0]).is_err());
        assert_eq!(auth.paired(), 0);
    }
}
