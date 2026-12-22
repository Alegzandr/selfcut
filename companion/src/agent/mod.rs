//! Tools, jobs and the MCP server. Sits on top of the rest of the crate.
//!
//! - `schema`: what the agent is told, and the check of what it sends
//! - `tools`: what each tool does
//! - `projects`, `document`: projects on disk, and the page that edits them
//! - `jobs`: renders in the background
//! - `scope`: the folders one agent may use
//! - `state`: which agent is around, and what it is working on
//! - `mcp`: the stdio server, a separate process that forwards to the rest

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::app::App;
use crate::hub::{AgentInfo, CommandImage, Progress};

mod document;
mod jobs;
mod mcp;
mod projects;
mod schema;
mod scope;
mod state;
#[cfg(test)]
mod tests;
mod tools;

pub use mcp::mcp_stdio;
pub use state::State;

/// Room for images in one answer. The official client gives up on a message
/// past 10 MB, and the agent would see nothing at all.
const IMAGE_BUDGET: usize = 8 * 1024 * 1024;

/// Body of `POST /v1/agent/call`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentCall {
    pub tool: String,
    #[serde(default)]
    pub arguments: Value,
    pub client: AgentInfo,
    /// The folders this agent was given with `mcp --root`. They stand in for
    /// those of the Companion, which may have been running since before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roots: Option<Vec<PathBuf>>,
}

/// One line of its answer.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum AgentEvent {
    Progress {
        value: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Result {
        content: Vec<Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        structured_content: Option<Value>,
        is_error: bool,
    },
}

/// `{tools, instructions}` in MCP shape: the body of `GET /v1/agent/tools`.
pub fn tools(_app: &App) -> Value {
    catalog()
}

/// The same for everyone: it is compiled in, and needs no running Companion.
fn catalog() -> Value {
    json!({ "tools": schema::CATALOG.tools, "instructions": schema::INSTRUCTIONS })
}

/// Runs one tool. The server drops the future when the caller hangs up, which
/// cancels it; exactly one `Result` is sent otherwise.
pub async fn call(app: App, req: AgentCall, out: mpsc::UnboundedSender<AgentEvent>) {
    let _present = app.agent.enter(&app, &req.client);
    let (progress, mut reported) = mpsc::unbounded_channel::<Progress>();
    let send = |Progress { value, message }| {
        let _ = out.send(AgentEvent::Progress { value, message });
    };
    let outcome = {
        let work = tools::run(&app, req, progress);
        tokio::pin!(work);
        loop {
            tokio::select! {
                biased;
                Some(progress) = reported.recv() => send(progress),
                outcome = &mut work => break outcome,
            }
        }
    };
    while let Ok(progress) = reported.try_recv() {
        send(progress);
    }
    let _ = out.send(match outcome {
        Ok(reply) => success(reply),
        Err(error) => failure(&error),
    });
}

fn success(reply: tools::Reply) -> AgentEvent {
    let tools::Reply { data, images, mut notes, project } = reply;
    // MCP wants an object there.
    let mut data = match data {
        Value::Object(map) => map,
        Value::Null => serde_json::Map::new(),
        other => serde_json::Map::from_iter([("result".to_owned(), other)]),
    };
    if let Some(project) = project {
        data.entry("project").or_insert(json!(project));
    }
    let (images, dropped) = within_budget(images);
    if dropped > 0 {
        notes.push(format!(
            "{dropped} images did not fit in one answer. Ask for fewer or smaller ones."
        ));
    }
    if !notes.is_empty() {
        data.insert("notes".into(), json!(notes));
    }
    let data = Value::Object(data);
    let mut content = vec![text(data.to_string())];
    for CommandImage { mime_type, data, label } in images {
        content.extend(label.map(text));
        content.push(json!({ "type": "image", "data": data, "mimeType": mime_type }));
    }
    AgentEvent::Result { content, structured_content: Some(data), is_error: false }
}

fn failure(error: &crate::error::ApiError) -> AgentEvent {
    let mut said = format!("{} ({})", error.message, error.code);
    if let Some(details) = &error.details {
        said.push_str(&format!("\n{details}"));
    }
    AgentEvent::Result {
        content: vec![text(said)],
        structured_content: Some(json!({ "error": error })),
        is_error: true,
    }
}

fn text(text: String) -> Value {
    json!({ "type": "text", "text": text })
}

fn within_budget(images: Vec<CommandImage>) -> (Vec<CommandImage>, usize) {
    let count = images.len();
    let mut room = IMAGE_BUDGET;
    let kept: Vec<_> = images
        .into_iter()
        .map_while(|image| {
            room = room.checked_sub(image.data.len())?;
            Some(image)
        })
        .collect();
    let dropped = count - kept.len();
    (kept, dropped)
}
