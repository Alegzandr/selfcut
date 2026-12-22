//! Who gets in: the guard, pairing, the three credentials, the session.

mod common;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{companion, companion_with, eventually, hello};
use selfcut_companion::client::Client;
use selfcut_companion::config::{Config, EDITOR_ORIGIN};
use selfcut_companion::hub::Role;
use selfcut_companion::instance::{self, Instance};
use selfcut_companion::proof::{Key, encode};
use selfcut_companion::util::{random_token, sha256};
use serde_json::{Value, json};

#[tokio::test]
async fn only_its_own_address_and_known_origins_are_answered() {
    let it =
        companion_with(|config| config.allow_origins = vec!["http://dev.test:5173".into()]).await;
    let own = format!("http://127.0.0.1:{}", it.port);
    let localhost = format!("localhost:{}", it.port);

    for host in ["evil.example", "evil.example:47811", "127.0.0.1", "127.0.0.1:1", "[::1]:1"] {
        let answer = it.send("GET", "/v1/hello", &[("host", host)], "").await;
        assert_eq!((answer.status, &*answer.code()), (403, "wrong_host"), "{host}");
        let answer = it.send("GET", "/app/", &[("host", host)], "").await;
        assert_eq!(answer.status, 403, "{host}");
    }
    assert_eq!(it.send("GET", "/v1/hello", &[("host", &localhost)], "").await.status, 200);

    for origin in [EDITOR_ORIGIN, "http://dev.test:5173", &own] {
        let answer = it.send("GET", "/v1/hello", &[("origin", origin)], "").await;
        assert_eq!(answer.status, 200, "{origin}");
        assert_eq!(answer.header("access-control-allow-origin"), origin);
    }
    let near_misses = [
        "https://evil.example",
        "null",
        "http://selfcut.alegzandr.com",
        "https://selfcut.alegzandr.com.evil.example",
        "https://selfcut.alegzandr.com:8443",
        "http://127.0.0.1:1",
    ];
    for origin in near_misses {
        let answer = it.send("GET", "/v1/hello", &[("origin", origin)], "").await;
        assert_eq!((answer.status, &*answer.code()), (403, "origin_not_allowed"), "{origin}");
        assert_eq!(answer.header("access-control-allow-origin"), "");
        assert_eq!(it.send("OPTIONS", "/v1/pair", &[("origin", origin)], "").await.status, 403);
    }
    // Embedded by a page rather than fetched: no Origin, but the browser tells.
    let embedded = [("sec-fetch-site", "cross-site")];
    assert_eq!(it.send("GET", "/v1/hello", &embedded, "").await.status, 403);
}

#[tokio::test]
async fn preflights_allow_what_the_editor_sends() {
    let it = companion().await;
    let asked = [
        ("origin", EDITOR_ORIGIN),
        ("access-control-request-method", "PUT"),
        ("access-control-request-headers", "authorization,x-file-name"),
        ("access-control-request-private-network", "true"),
    ];
    let answer = it.send("OPTIONS", "/v1/outputs/x", &asked, "").await;
    assert_eq!(answer.status, 204);
    assert_eq!(answer.header("access-control-allow-private-network"), "true");
    assert!(answer.header("access-control-allow-methods").contains("PUT"));
    assert!(answer.header("access-control-allow-headers").contains("x-file-name"));
    assert!(answer.header("vary").contains("Origin"));
}

#[tokio::test]
async fn pairing_from_the_link_to_the_revocation() {
    let it = companion().await;
    let status = |origin: &'static str, token: String| {
        let it = &it;
        async move {
            let bearer = format!("Bearer {token}");
            let headers = [("origin", origin), ("authorization", &*bearer)];
            it.send("GET", "/v1/status", &headers, "").await
        }
    };
    let body = || it.asks_to_pair(&random_token()).to_string();
    // Without an origin there is no telling who is asking.
    assert_eq!(it.send("POST", "/v1/pair", &[], body()).await.code(), "origin_missing");
    // A code no link brought.
    let answer = it.send("POST", "/v1/pair", &[("origin", EDITOR_ORIGIN)], body()).await;
    assert_eq!((answer.status, &*answer.code()), (403, "wrong_code"));

    let page = it.paired().await;
    let answer = status(EDITOR_ORIGIN, page.token.clone()).await;
    assert_eq!(answer.status, 200);
    let known = answer.json();
    assert_eq!(known["mcp"]["args"], json!(["mcp"]));
    for field in ["version", "platform", "ffmpeg", "formats", "folders", "agents"] {
        assert!(!known[field].is_null(), "{field}");
    }
    // The token is worth nothing from elsewhere, nor in place of the others.
    let elsewhere = format!("http://127.0.0.1:{}", it.port);
    let bearer = format!("Bearer {}", page.token);
    let headers = [("origin", &*elsewhere), ("authorization", &*bearer)];
    assert_eq!(it.send("GET", "/v1/status", &headers, "").await.status, 401);
    let headers = [("authorization", &*bearer)];
    assert_eq!(it.send("GET", "/v1/agent/tools", &headers, "").await.status, 401);
    assert_eq!(it.send("GET", "/v1/status", &headers, "").await.status, 401);

    let mut session = it.session(&page).await;
    assert_eq!(it.page_json(&page, "DELETE", "/v1/pair", Value::Null).await.status, 204);
    assert_eq!(session.closed().await, Some(4401));
    assert_eq!(status(EDITOR_ORIGIN, page.token.clone()).await.status, 401);
}

#[tokio::test]
async fn it_proves_itself_before_anyone_hands_over_a_secret() {
    let it = companion().await;
    let page = it.paired().await;
    let nonce = random_token();
    let ask = async |secret: &str, origin: Option<&str>| {
        let id = encode(&Key(&sha256(secret)).id());
        let body = json!({ "id": id, "nonce": nonce }).to_string();
        let headers: Vec<_> = origin.map(|origin| ("origin", origin)).into_iter().collect();
        it.send("POST", "/v1/prove", &headers, body).await
    };
    let expected = |secret: &str| json!(encode(&Key(&sha256(secret)).prove(it.port, &nonce)));
    let answer = ask(&page.token, Some(EDITOR_ORIGIN)).await;
    assert_eq!((answer.status, &answer.json()["proof"]), (200, &expected(&page.token)));
    assert_eq!(ask(&it.app.secret, None).await.json()["proof"], expected(&it.app.secret));
    // Each to its holder, and to nobody else that it even exists.
    let other = ask(&it.app.secret, Some(EDITOR_ORIGIN)).await;
    assert_eq!((other.status, &*other.code()), (404, "unknown"));
    assert_eq!(ask(&page.token, None).await.code(), "unknown");
    assert_eq!(ask(&page.token, Some("https://evil.example")).await.status, 403);
}

/// Another user of the machine who was there first, and writes down what comes.
#[tokio::test]
async fn whoever_listens_in_our_place_learns_no_secret() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let heard = Arc::new(Mutex::new(Vec::new()));
    let ear = heard.clone();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let ear = ear.clone();
            tokio::spawn(async move {
                let mut buffer = [0; 4096];
                while let Ok(n @ 1..) = stream.read(&mut buffer).await {
                    ear.lock().unwrap().extend(&buffer[..n]);
                    // Says yes to everything, and sends a proof back.
                    let proof = encode(&sha256("a guess"));
                    let body = json!({ "app": "selfcut-companion", "proof": proof }).to_string();
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\
                         Content-Length: {}\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all((head + &body).as_bytes()).await;
                }
            });
        }
    });

    let dir = tempfile::tempdir().unwrap();
    let config = Config::isolated(dir.path());
    std::fs::create_dir_all(&config.state_dir).unwrap();
    let lock = instance::acquire(&config.state_dir).unwrap().unwrap();
    let secret = random_token();
    let version = "1.0.0".into();
    lock.publish(&Instance { port, secret: secret.clone(), version, pid: 1 }).unwrap();
    assert!(Client::find(&config).await.is_none());
    let heard = String::from_utf8(heard.lock().unwrap().clone()).unwrap();
    assert!(heard.contains("/v1/prove"), "{heard}");
    assert!(!heard.contains(&secret) && !heard.contains("/v1/hello"), "{heard}");
}

#[tokio::test]
async fn no_page_gets_to_the_agent_routes() {
    let it = companion().await;
    let bearer = format!("Bearer {}", it.app.secret);
    assert_eq!(it.agent("GET", "/v1/agent/tools", Value::Null).await.status, 200);
    for (method, path) in [
        ("GET", "/v1/agent/tools"),
        ("POST", "/v1/agent/call"),
        ("POST", "/v1/control/link"),
        ("POST", "/v1/control/quit"),
    ] {
        let own = format!("http://127.0.0.1:{}", it.port);
        for origin in [EDITOR_ORIGIN, &own] {
            let headers = [("origin", origin), ("authorization", &*bearer)];
            assert_eq!(it.send(method, path, &headers, "{}").await.status, 403, "{path}");
        }
        let headers = [("sec-fetch-site", "same-origin"), ("authorization", &*bearer)];
        assert_eq!(it.send(method, path, &headers, "{}").await.status, 403, "{path}");
        assert_eq!(it.send(method, path, &[], "{}").await.status, 401, "{path}");
        let headers = [("authorization", "Bearer wrong")];
        assert_eq!(it.send(method, path, &headers, "{}").await.status, 401, "{path}");
    }
}

#[tokio::test]
async fn pairing_locks_after_five_wrong_codes() {
    let it = companion().await;
    let page = [("origin", EDITOR_ORIGIN)];
    for _ in 0..5 {
        let guess = r#"{"id":"guess","nonce":"n","proof":"p"}"#;
        let answer = it.send("POST", "/v1/pair", &page, guess).await;
        assert_eq!(answer.code(), "wrong_code");
    }
    let code = random_token();
    it.app.open_link(&format!("selfcut://pair?code={code}")).unwrap();
    let body = it.asks_to_pair(&code).to_string();
    let answer = it.send("POST", "/v1/pair", &page, body).await;
    assert_eq!((answer.status, &*answer.code()), (429, "pairing_locked"));
}

#[tokio::test]
async fn links_do_what_they_say_and_nothing_else() {
    let it = companion().await;
    let code = random_token();
    for good in [
        "selfcut://launch".to_owned(),
        "SELFCUT://launch/".into(),
        format!("selfcut://pair/?code={code}"),
    ] {
        assert!(it.app.open_link(&good).is_ok(), "{good}");
    }
    for bad in
        ["selfcut://", "selfcut://quit", "selfcut://pair", "selfcut://pair?code=1", "http://x"]
    {
        assert_eq!(it.app.open_link(bad).unwrap_err().code, "invalid_link", "{bad}");
    }
}

#[tokio::test]
async fn a_session_takes_a_fresh_ticket_and_the_right_role() {
    let it = companion().await;
    let page = it.paired().await;
    let ticket = it.ticket(&page).await;
    assert!(it.open_socket("https://evil.example", &ticket).await.is_err());
    assert!(it.open_socket(EDITOR_ORIGIN, "nope").await.is_err());
    let mut socket = it.open_socket(EDITOR_ORIGIN, &ticket).await.unwrap();
    assert!(it.open_socket(EDITOR_ORIGIN, &ticket).await.is_err());
    // A paired tab may not pass for the engine, which obeys without asking.
    socket.say(hello("engine")).await;
    assert_eq!(socket.closed().await, Some(4403));

    let mut old = it.open_socket(EDITOR_ORIGIN, &it.ticket(&page).await).await.unwrap();
    let mut greeting = hello("tab");
    greeting["protocol"] = json!(2);
    old.say(greeting).await;
    assert_eq!(old.closed().await, Some(4426));
    assert!(it.app.hub.pages().is_empty());
}

#[tokio::test]
async fn requests_and_answers_cross_the_socket() {
    let it = companion().await;
    let page = it.paired().await;
    let mut socket = it.session(&page).await;
    let known = it.app.hub.pages().remove(0);
    assert_eq!((known.role, known.project.unwrap().revision), (Role::Tab, 7));

    socket
        .say(json!({ "type": "event", "name": "project",
            "project": { "id": "p", "name": "Q", "durationMs": 0, "clips": 0, "revision": 8 } }))
        .await;
    socket.say(json!({ "type": "event", "name": "from the future" })).await;
    eventually("the new name", || it.app.hub.pages()[0].project.as_ref().unwrap().name == "Q")
        .await;

    let ask = |method: &'static str| {
        let hub = it.app.hub.clone();
        let (sink, progress) = tokio::sync::mpsc::unbounded_channel();
        let asked = tokio::spawn(async move {
            hub.request(known.id, method, json!({ "n": 1 }), Some(sink)).await
        });
        (asked, progress)
    };
    let (first, mut progress) = ask("one");
    let one = socket.hear().await;
    let (second, _) = ask("two");
    let two = socket.hear().await;
    assert_eq!((&one["type"], &one["method"]), (&json!("request"), &json!("one")));
    assert_eq!(one["params"], json!({ "n": 1 }));
    // Answered in the other order.
    let refusal = json!({ "code": "nope", "message": "No.", "details": [1] });
    socket.say(json!({ "type": "response", "id": two["id"], "ok": false, "error": refusal })).await;
    socket.say(json!({ "type": "progress", "id": one["id"], "value": 0.25, "message": "m" })).await;
    let image = json!({ "mimeType": "image/png", "data": "AA==" });
    let result = json!({ "data": { "x": 1 }, "mutated": true, "images": [image] });
    socket.say(json!({ "type": "response", "id": one["id"], "ok": true, "result": result })).await;
    let error = second.await.unwrap().unwrap_err();
    assert_eq!((&*error.code, error.details), ("nope", Some(json!([1]))));
    assert_eq!(progress.recv().await.unwrap().value, 0.25);
    let result = first.await.unwrap().unwrap();
    assert!(result.mutated && result.images.len() == 1 && result.data["x"] == 1);

    let (dropped, _) = ask("three");
    let three = socket.hear().await;
    dropped.abort();
    assert_eq!(socket.hear().await, json!({ "type": "cancel", "id": three["id"] }));

    let (orphan, _) = ask("four");
    socket.hear().await;
    drop(socket);
    assert_eq!(orphan.await.unwrap().unwrap_err().code, "page_gone");
    eventually("the page is gone", || it.app.hub.pages().is_empty()).await;
}

#[tokio::test]
async fn an_agent_that_hangs_up_has_canceled() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let it = companion().await;
    let page = it.paired().await;
    let mut socket = it.session(&page).await;
    let body = json!({
        "tool": "get_project", "arguments": {}, "client": { "id": "a", "name": "Agent" },
    })
    .to_string();
    let mut raw = tokio::net::TcpStream::connect(("127.0.0.1", it.port)).await.unwrap();
    let head = format!(
        "POST /v1/agent/call HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\
         Content-Length: {}\r\n\r\n{body}",
        it.port,
        it.app.secret,
        body.len()
    );
    raw.write_all(head.as_bytes()).await.unwrap();
    let request = loop {
        let message = socket.hear().await;
        if message["type"] == "request" {
            break message;
        }
    };
    let mut start = [0; 12];
    raw.read_exact(&mut start).await.unwrap();
    assert_eq!(&start, b"HTTP/1.1 200");
    drop(raw);
    let cancel = tokio::time::timeout(Duration::from_secs(5), socket.hear()).await.unwrap();
    assert_eq!(cancel, json!({ "type": "cancel", "id": request["id"] }));
    eventually("nothing is running", || !it.app.activity.is_busy()).await;
}
