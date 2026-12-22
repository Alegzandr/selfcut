//! The Model Context Protocol over stdio, by hand: a few JSON-RPC messages, one
//! per line, are not worth a framework in a binary that wants to stay small.
//!
//! This is its own process, started by the MCP client. It holds no project: it
//! forwards each call to the Companion, which it starts on the first one.
//! Merely having SelfCut configured in an MCP client launches nothing.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::ExitCode;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::future::BoxFuture;
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;
use tokio::task::JoinSet;

use super::{AgentCall, catalog, schema};
use crate::client::{Client, Lines, own_roots};
use crate::config::{Config, VERSION};
use crate::error::{ApiError, Result};
use crate::hub::AgentInfo;
use crate::util::{lock, random_id};

/// Newest first: what the official SDK speaks. A client asking for anything else
/// is offered the newest, and leaves if it cannot speak that.
const VERSIONS: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
/// Results carry `structuredContent` from this version on.
const STRUCTURED_SINCE: &str = "2025-06-18";

const PARSE_ERROR: i64 = -32700;
const INVALID_REQUEST: i64 = -32600;
const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

/// Once the client closed its side, how long answers under way get to leave.
const LAST_WORDS: Duration = Duration::from_secs(1);

/// The stdio MCP server behind `selfcut-companion mcp`. Owns stdin and stdout
/// until the client closes them, and builds its own runtime.
pub fn mcp_stdio(config: &Config) -> ExitCode {
    let runtime =
        tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
    let runtime = match runtime {
        Ok(runtime) => runtime,
        Err(err) => {
            eprintln!("selfcut-companion mcp: {err}");
            return ExitCode::FAILURE;
        }
    };
    let (incoming, lines) = mpsc::unbounded_channel();
    let (outgoing, mut written) = mpsc::unbounded_channel::<Value>();
    // Plain threads for the pipes: a blocked read must not hold the exit back.
    std::thread::spawn(move || read_lines(std::io::stdin(), &incoming));
    let writer = std::thread::spawn(move || {
        let mut stdout = std::io::stdout().lock();
        while let Some(message) = written.blocking_recv() {
            let line = format!("{message}\n");
            if stdout.write_all(line.as_bytes()).and_then(|()| stdout.flush()).is_err() {
                return;
            }
        }
    });
    let companion = Arc::new(Companion { config: config.clone(), client: Mutex::default() });
    runtime.block_on(serve(companion, lines, outgoing));
    runtime.shutdown_background();
    let _ = writer.join();
    ExitCode::SUCCESS
}

fn read_lines(input: impl Read, lines: &mpsc::UnboundedSender<Vec<u8>>) {
    let mut input = BufReader::new(input);
    loop {
        let mut line = Vec::new();
        match input.read_until(b'\n', &mut line) {
            Ok(1..) if lines.send(line).is_ok() => {}
            _ => return,
        }
    }
}

/// What answers the calls. A seam for the tests, which have no other process.
trait Backend: Send + Sync + 'static {
    /// `{tools, instructions}`. Must not start anything.
    fn tools(&self) -> BoxFuture<'_, Value>;
    /// Sends the lines of `/v1/agent/call` as they come. Dropped to cancel.
    fn call(
        &self,
        call: AgentCall,
        lines: mpsc::UnboundedSender<Value>,
    ) -> BoxFuture<'_, Result<()>>;
}

struct Companion {
    config: Config,
    /// The running instance, until a call finds out that it is gone.
    client: Mutex<Option<Arc<Client>>>,
}

impl Companion {
    fn known(&self) -> Option<Arc<Client>> {
        lock(&self.client).clone()
    }

    fn remember(&self, client: Option<Client>) -> Option<Arc<Client>> {
        let client = client.map(Arc::new);
        lock(&self.client).clone_from(&client);
        client
    }

    async fn connect(&self) -> Result<Arc<Client>> {
        if let Some(client) = self.known() {
            return Ok(client);
        }
        let client = Client::find_or_start(&self.config).await?;
        Ok(self.remember(Some(client)).expect("one was given"))
    }

    async fn stream(&self, body: &Value) -> Result<Lines> {
        let client = self.connect().await?;
        match client.stream("/v1/agent/call", body).await {
            // It restarted, most likely for an update: another port or another
            // secret. Both codes promise that this call was never looked at.
            Err(err) if matches!(err.code.as_ref(), "unreachable" | "unauthorized") => {
                self.remember(None);
                self.connect().await?.stream("/v1/agent/call", body).await
            }
            other => other,
        }
    }
}

impl Backend for Companion {
    fn tools(&self) -> BoxFuture<'_, Value> {
        Box::pin(async {
            let client = match self.known() {
                Some(client) => Some(client),
                None => self.remember(Client::find(&self.config).await),
            };
            // A running Companion may be newer than this process. With none
            // running, the one that will be started is this very binary.
            match client {
                Some(client) => client.get("/v1/agent/tools").await.unwrap_or_else(|_| catalog()),
                None => catalog(),
            }
        })
    }

    fn call(
        &self,
        mut call: AgentCall,
        events: mpsc::UnboundedSender<Value>,
    ) -> BoxFuture<'_, Result<()>> {
        Box::pin(async move {
            call.roots = own_roots(&self.config);
            let body = serde_json::to_value(&call).unwrap_or_default();
            let mut lines = self.stream(&body).await?;
            while let Some(line) = lines.next().await {
                let _ = events.send(line?);
            }
            Ok(())
        })
    }
}

/// What the client said of itself, and what was agreed on.
#[derive(Clone)]
struct Session {
    agent: AgentInfo,
    version: &'static str,
}

struct Server<B> {
    backend: Arc<B>,
    out: mpsc::UnboundedSender<Value>,
    session: Session,
    /// Tool calls under way, by request id as JSON text: 1 and "1" are two ids.
    running: Arc<Mutex<HashMap<String, tokio::task::AbortHandle>>>,
    tasks: JoinSet<()>,
}

async fn serve<B: Backend>(
    backend: Arc<B>,
    mut lines: mpsc::UnboundedReceiver<Vec<u8>>,
    out: mpsc::UnboundedSender<Value>,
) {
    let agent = AgentInfo { id: random_id(), name: "Agent".into() };
    let mut server = Server {
        backend,
        out,
        session: Session { agent, version: VERSIONS[0] },
        running: Arc::default(),
        tasks: JoinSet::new(),
    };
    while let Some(line) = lines.recv().await {
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        match serde_json::from_slice(&line) {
            // Protocol 2025-03-26 had batches. Answers may come one by one.
            Ok(Value::Array(batch)) if !batch.is_empty() => {
                batch.into_iter().for_each(|message| server.handle(message));
            }
            Ok(message) => server.handle(message),
            Err(err) => server.refuse(Value::Null, PARSE_ERROR, format!("Not valid JSON: {err}.")),
        }
        while server.tasks.try_join_next().is_some() {}
    }
    // Nobody is left to read a tool's answer, so its work is called off, once
    // what was nearly there has had its chance.
    let finish = async { while server.tasks.join_next().await.is_some() {} };
    let _ = tokio::time::timeout(LAST_WORDS, finish).await;
    server.tasks.shutdown().await;
}

impl<B: Backend> Server<B> {
    fn handle(&mut self, message: Value) {
        let Value::Object(mut message) = message else {
            return self.refuse(Value::Null, INVALID_REQUEST, "A message must be a JSON object.");
        };
        let id = message.remove("id");
        let Some(Value::String(method)) = message.remove("method") else {
            // An answer to a request: this server makes none, so it is a stray.
            if message.contains_key("result") || message.contains_key("error") {
                return;
            }
            let id = id.unwrap_or_default();
            return self.refuse(id, INVALID_REQUEST, "A request needs a `method`.");
        };
        let params = match message.remove("params") {
            Some(Value::Object(params)) => params,
            None | Some(Value::Null) => Map::new(),
            Some(_) => {
                if let Some(id) = id {
                    self.refuse(id, INVALID_PARAMS, "`params` must be an object.");
                }
                return;
            }
        };
        match id {
            None => self.notified(&method, &params),
            Some(id @ (Value::String(_) | Value::Number(_))) => self.asked(id, &method, params),
            Some(_) => {
                self.refuse(Value::Null, INVALID_REQUEST, "`id` must be a string or a number.");
            }
        }
    }

    fn notified(&mut self, method: &str, params: &Map<String, Value>) {
        if method != "notifications/cancelled" {
            return;
        }
        let id = params.get("requestId").unwrap_or(&Value::Null).to_string();
        let running = lock(&self.running).remove(&id);
        if let Some(call) = running {
            call.abort();
        }
    }

    fn asked(&mut self, id: Value, method: &str, params: Map<String, Value>) {
        match method {
            "initialize" => {
                let result = self.initialize(&params);
                self.answer(id, result);
            }
            "ping" => self.answer(id, json!({})),
            "tools/list" => {
                let (backend, out) = (self.backend.clone(), self.out.clone());
                self.tasks.spawn(async move {
                    let tools = backend.tools().await["tools"].take();
                    let _ = out.send(response(id, json!({ "tools": tools })));
                });
            }
            "tools/call" => self.call(id, params),
            _ => self.refuse(id, METHOD_NOT_FOUND, format!("Unknown method \"{method}\".")),
        }
    }

    fn initialize(&mut self, params: &Map<String, Value>) -> Value {
        let asked = params.get("protocolVersion").and_then(Value::as_str);
        let version = VERSIONS.iter().find(|known| Some(**known) == asked).unwrap_or(&VERSIONS[0]);
        self.session.version = version;
        let info = params.get("clientInfo").unwrap_or(&Value::Null);
        let name = info["title"].as_str().or(info["name"].as_str()).map(str::trim);
        if let Some(name) = name.filter(|name| !name.is_empty()) {
            // It is shown to the user, who should not have to read an essay.
            self.session.agent.name = name.chars().filter(|c| !c.is_control()).take(60).collect();
        }
        json!({
            "protocolVersion": version,
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "selfcut", "title": "SelfCut", "version": VERSION },
            "instructions": schema::INSTRUCTIONS,
        })
    }

    fn call(&mut self, id: Value, mut params: Map<String, Value>) {
        let Some(Value::String(tool)) = params.remove("name") else {
            return self.refuse(id, INVALID_PARAMS, "tools/call needs the `name` of a tool.");
        };
        let key = id.to_string();
        let mut running = lock(&self.running);
        if running.contains_key(&key) {
            drop(running);
            return self.refuse(id, INVALID_REQUEST, "This request id is already in use.");
        }
        let token = params.get("_meta").map(|meta| meta["progressToken"].clone());
        let token = token.filter(|token| token.is_string() || token.is_number());
        let arguments = params.remove("arguments").unwrap_or_default();
        let client = self.session.agent.clone();
        let call = AgentCall { tool, arguments, client, roots: None };
        let structured = self.session.version >= STRUCTURED_SINCE;
        let (backend, out) = (self.backend.clone(), self.out.clone());
        let calls = self.running.clone();
        let task = self.tasks.spawn({
            let key = key.clone();
            async move {
                let result = forward(&*backend, call, token, &out, structured).await;
                // Whoever takes the entry out has the last word: an answer never
                // follows a cancel.
                let mine = lock(&calls).remove(&key);
                if mine.is_some() {
                    let _ = out.send(response(id, result));
                }
            }
        });
        // Still under the lock, so the task cannot have looked for it yet.
        running.insert(key, task);
    }

    fn answer(&self, id: Value, result: Value) {
        let _ = self.out.send(response(id, result));
    }

    fn refuse(&self, id: Value, code: i64, message: impl Into<String>) {
        let error = json!({ "code": code, "message": message.into() });
        let _ = self.out.send(json!({ "jsonrpc": "2.0", "id": id, "error": error }));
    }
}

fn response(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// One tool call, from its lines to an MCP result.
async fn forward<B: Backend>(
    backend: &B,
    call: AgentCall,
    token: Option<Value>,
    out: &mpsc::UnboundedSender<Value>,
    structured: bool,
) -> Value {
    let (sender, mut lines) = mpsc::unbounded_channel();
    let work = backend.call(call, sender);
    tokio::pin!(work);
    let mut ended = None;
    let mut reached = -1.0;
    loop {
        let line = tokio::select! {
            biased;
            line = lines.recv() => line,
            outcome = &mut work, if ended.is_none() => {
                ended = Some(outcome);
                continue;
            }
        };
        // The sender lives in `work`, so running dry means it is over.
        let Some(mut line) = line else { break };
        if line["type"] == "result" {
            let mut result = json!({
                "content": line["content"].take(),
                "isError": line["isError"].as_bool().unwrap_or(false),
            });
            let content = line["structuredContent"].take();
            if structured && content.is_object() {
                result["structuredContent"] = content;
            }
            return result;
        }
        // Progress must grow, says the protocol, and a retry starts over.
        let value = line["value"].as_f64().unwrap_or(0.0);
        if let Some(token) = token.as_ref().filter(|_| value > reached) {
            reached = value;
            let mut params = json!({ "progressToken": token, "progress": value, "total": 1 });
            if line["message"].is_string() {
                params["message"] = line["message"].take();
            }
            let method = "notifications/progress";
            let _ = out.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }));
        }
    }
    let error = match ended {
        Some(Err(err)) if err.code != "connection_lost" => err,
        _ => ApiError::new(
            "connection_lost",
            "The Companion stopped before it answered, so the outcome of this call is unknown. \
             Call get_project to see what the project looks like before you try again.",
        ),
    };
    json!({
        "content": [{ "type": "text", "text": error.to_string() }],
        "isError": true,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    /// Answers by tool name, and counts what it was asked.
    #[derive(Default)]
    struct Fake {
        calls: AtomicUsize,
        cancelled: Arc<AtomicUsize>,
        seen: Mutex<Vec<AgentCall>>,
    }

    struct CountDrop(Arc<AtomicUsize>);
    impl Drop for CountDrop {
        fn drop(&mut self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }

    impl Backend for Fake {
        fn tools(&self) -> BoxFuture<'_, Value> {
            Box::pin(async { catalog() })
        }

        fn call(
            &self,
            call: AgentCall,
            lines: mpsc::UnboundedSender<Value>,
        ) -> BoxFuture<'_, Result<()>> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.seen.lock().unwrap().push(call.clone());
            let cancelled = self.cancelled.clone();
            Box::pin(async move {
                match call.tool.as_str() {
                    "slow" => {
                        let _cancelled = CountDrop(cancelled);
                        std::future::pending().await
                    }
                    "broken" => Err(ApiError::new("no_companion", "It could not be started.")),
                    "vanishes" => Err(ApiError::new("connection_lost", "reset by peer")),
                    "silent" => Ok(()),
                    tool => {
                        for value in [0.2, 0.1, 0.6] {
                            lines.send(json!({ "type": "progress", "value": value })).unwrap();
                        }
                        let text = format!("did {tool}");
                        lines
                            .send(json!({
                                "type": "result",
                                "content": [{ "type": "text", "text": text }],
                                "structuredContent": { "ok": true },
                                "isError": false,
                            }))
                            .unwrap();
                        Ok(())
                    }
                }
            })
        }
    }

    struct Talk {
        backend: Arc<Fake>,
        input: mpsc::UnboundedSender<Vec<u8>>,
        output: mpsc::UnboundedReceiver<Value>,
        server: tokio::task::JoinHandle<()>,
    }

    impl Talk {
        fn start() -> Self {
            let backend = Arc::new(Fake::default());
            let (input, lines) = mpsc::unbounded_channel();
            let (out, output) = mpsc::unbounded_channel();
            let server = tokio::spawn(serve(backend.clone(), lines, out));
            Self { backend, input, output, server }
        }

        fn raw(&self, line: &str) {
            self.input.send(format!("{line}\n").into_bytes()).unwrap();
        }

        fn say(&self, message: Value) {
            self.raw(&message.to_string());
        }

        fn ask(&self, id: Value, method: &str, params: Value) {
            self.say(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }));
        }

        async fn hear(&mut self) -> Value {
            let heard = tokio::time::timeout(Duration::from_secs(5), self.output.recv()).await;
            heard.expect("an answer").expect("an open server")
        }
    }

    #[tokio::test]
    async fn initialize_agrees_on_a_version_and_starts_nothing() {
        for (asked, agreed) in [
            ("2024-11-05", "2024-11-05"),
            ("2025-11-25", "2025-11-25"),
            ("1999-01-01", VERSIONS[0]),
        ] {
            let mut talk = Talk::start();
            let info = json!({ "name": "test-client", "version": "1" });
            let params =
                json!({ "protocolVersion": asked, "capabilities": {}, "clientInfo": info });
            talk.ask(json!(0), "initialize", params);
            let result = talk.hear().await["result"].take();
            assert_eq!(result["protocolVersion"], agreed);
            assert_eq!(result["capabilities"], json!({ "tools": {} }));
            assert_eq!(result["serverInfo"]["name"], "selfcut");
            assert!(result["instructions"].as_str().unwrap().contains("companion_status"));
            talk.say(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }));
            talk.ask(json!("list"), "tools/list", json!({}));
            let answer = talk.hear().await;
            assert_eq!(answer["id"], "list");
            assert!(answer["result"]["tools"].as_array().unwrap().len() > 10);
            assert_eq!(talk.backend.calls.load(Ordering::SeqCst), 0);
        }
    }

    /// The real backend, on a machine where no Companion runs.
    #[tokio::test]
    async fn listing_tools_does_not_start_the_companion() {
        let dir = tempfile::tempdir().unwrap();
        let config = Config::isolated(dir.path());
        let companion = Companion { config, client: Mutex::default() };
        assert_eq!(companion.tools().await, catalog());
        assert!(companion.known().is_none());
        // Starting it would have left a state directory behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn a_call_reports_growing_progress_then_one_result() {
        let mut talk = Talk::start();
        let info = json!({ "name": "alexandre", "title": "Alexandre", "version": "1" });
        talk.ask(json!(0), "initialize", json!({ "clientInfo": info }));
        talk.hear().await;
        let params =
            json!({ "name": "t", "arguments": { "a": 1 }, "_meta": { "progressToken": "p" } });
        talk.ask(json!(7), "tools/call", params);
        for expected in [0.2, 0.6] {
            let progress = talk.hear().await;
            assert_eq!(progress["method"], "notifications/progress");
            assert_eq!(progress["params"]["progressToken"], "p");
            assert_eq!(progress["params"]["progress"], expected);
        }
        let answer = talk.hear().await;
        assert_eq!(answer["id"], 7);
        assert_eq!(answer["result"]["content"][0]["text"], "did t");
        assert_eq!(answer["result"]["structuredContent"]["ok"], true);
        let seen = talk.backend.seen.lock().unwrap();
        assert_eq!(
            (seen[0].client.name.as_str(), &seen[0].arguments["a"]),
            ("Alexandre", &json!(1))
        );
    }

    #[tokio::test]
    async fn no_token_no_progress_and_no_structure_for_older_clients() {
        let mut talk = Talk::start();
        talk.ask(json!(0), "initialize", json!({ "protocolVersion": "2025-03-26" }));
        talk.hear().await;
        talk.ask(json!(1), "tools/call", json!({ "name": "t" }));
        let answer = talk.hear().await;
        assert_eq!(answer["id"], 1);
        assert!(answer["result"].get("structuredContent").is_none());
    }

    #[tokio::test]
    async fn a_cancelled_call_stops_without_an_answer_and_others_go_on() {
        let mut talk = Talk::start();
        talk.ask(json!(1), "tools/call", json!({ "name": "slow" }));
        talk.ask(json!("1"), "tools/call", json!({ "name": "slow" }));
        talk.ask(json!(2), "tools/call", json!({ "name": "quick" }));
        assert_eq!(talk.hear().await["id"], 2);
        let cancel = |id: Value| json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": id } });
        talk.say(cancel(json!(1)));
        talk.say(cancel(json!("unknown")));
        talk.ask(json!(3), "ping", json!({}));
        assert_eq!(talk.hear().await, json!({ "jsonrpc": "2.0", "id": 3, "result": {} }));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(talk.backend.cancelled.load(Ordering::SeqCst), 1);
        // Its id is free again, and the call with the string id still runs.
        talk.ask(json!("1"), "tools/call", json!({ "name": "quick" }));
        assert_eq!(talk.hear().await["error"]["code"], INVALID_REQUEST);
        talk.ask(json!(1), "tools/call", json!({ "name": "quick" }));
        assert_eq!(talk.hear().await["id"], 1);
    }

    #[tokio::test]
    async fn malformed_input_gets_a_clean_error_and_the_server_goes_on() {
        let mut talk = Talk::start();
        let mut code = async |line: &str| {
            talk.raw(line);
            let answer = talk.hear().await;
            (answer["id"].clone(), answer["error"]["code"].as_i64().unwrap_or_default())
        };
        assert_eq!(code("{nope").await, (Value::Null, PARSE_ERROR));
        assert_eq!(code("[]").await, (Value::Null, INVALID_REQUEST));
        assert_eq!(code("3").await, (Value::Null, INVALID_REQUEST));
        assert_eq!(code(r#"{"id":1}"#).await, (json!(1), INVALID_REQUEST));
        assert_eq!(code(r#"{"id":null,"method":"ping"}"#).await, (Value::Null, INVALID_REQUEST));
        assert_eq!(code(r#"{"id":1,"method":"nope"}"#).await, (json!(1), METHOD_NOT_FOUND));
        assert_eq!(
            code(r#"{"id":1,"method":"ping","params":3}"#).await,
            (json!(1), INVALID_PARAMS)
        );
        assert_eq!(code(r#"{"id":1,"method":"tools/call"}"#).await, (json!(1), INVALID_PARAMS));
        // Silence for what expects none: blank lines, strays, unknown notifications.
        talk.raw("  \r");
        talk.raw(r#"{"id":4,"result":{}}"#);
        talk.raw(r#"{"method":"notifications/whatever"}"#);
        talk.raw(r#"[{"id":5,"method":"ping"},{"id":6,"method":"ping"}]"#);
        assert_eq!(talk.hear().await["id"], 5);
        assert_eq!(talk.hear().await["id"], 6);
    }

    #[tokio::test]
    async fn failures_of_the_companion_are_tool_errors_the_agent_can_read() {
        let mut talk = Talk::start();
        for (tool, says) in [
            ("broken", "It could not be started."),
            ("vanishes", "outcome of this call is unknown"),
            ("silent", "outcome of this call is unknown"),
        ] {
            talk.ask(json!(tool), "tools/call", json!({ "name": tool }));
            let answer = talk.hear().await;
            assert_eq!(answer["result"]["isError"], true);
            let text = answer["result"]["content"][0]["text"].as_str().unwrap();
            assert!(text.contains(says), "{text}");
        }
    }

    #[tokio::test]
    async fn closing_stdin_calls_off_what_runs_and_ends() {
        let talk = Talk::start();
        talk.ask(json!(1), "tools/call", json!({ "name": "slow" }));
        let Talk { backend, input, server, output: _output } = talk;
        drop(input);
        tokio::time::timeout(Duration::from_secs(5), server).await.unwrap().unwrap();
        assert_eq!(backend.cancelled.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn lines_survive_a_missing_last_newline() {
        let (sender, mut lines) = mpsc::unbounded_channel();
        read_lines("{}\n{\"a\":1}".as_bytes(), &sender);
        assert_eq!(lines.blocking_recv().unwrap(), b"{}\n");
        assert_eq!(lines.blocking_recv().unwrap(), b"{\"a\":1}");
        drop(sender);
        assert!(lines.blocking_recv().is_none());
    }
}
