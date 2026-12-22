//! Renders in the background, followed by id.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::sync::{Notify, mpsc, watch};
use tokio::time::Instant;

use super::projects::RenderGuard;
use crate::app::App;
use crate::error::{ApiError, Result};
use crate::hub::Progress;
use crate::log::timestamp;
use crate::util::{lock, now_ms, random_id};

const KEPT: usize = 50;

#[derive(Clone, Default)]
pub struct Jobs(Arc<Mutex<Vec<Job>>>);

#[derive(Clone)]
struct Job {
    id: String,
    status: watch::Receiver<Status>,
    cancel: Arc<Notify>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Running,
    Done,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    pub job_id: String,
    pub project: String,
    pub state: State,
    /// From 0 to 1.
    pub progress: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// Where the file goes. It exists once the job is done.
    pub path: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// What the editor says of the file it made.
    #[serde(skip_serializing_if = "Value::is_null")]
    pub output: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ApiError>,
    pub started: String,
}

/// A render about to start: its page is reserved, its destination decided.
pub struct Render {
    pub id: String,
    pub project: String,
    pub guard: RenderGuard,
    pub params: Value,
    pub output: String,
    pub path: PathBuf,
}

pub fn unknown(id: &str) -> ApiError {
    ApiError::not_found(format!(
        "No job is called \"{id}\". list_jobs has the ones since the Companion started; renders do \
         not survive a restart of it."
    ))
}

pub fn new_id() -> String {
    format!("render-{}", &random_id()[..6])
}

impl Jobs {
    fn jobs(&self) -> MutexGuard<'_, Vec<Job>> {
        lock(&self.0)
    }

    pub fn start(&self, app: &App, render: Render) {
        let (publish, status) = watch::channel(Status {
            job_id: render.id.clone(),
            project: render.project.clone(),
            state: State::Running,
            progress: 0.0,
            message: None,
            path: render.path.clone(),
            size: None,
            output: Value::Null,
            error: None,
            started: timestamp(now_ms()),
        });
        let cancel = Arc::new(Notify::new());
        let mut jobs = self.jobs();
        jobs.push(Job { id: render.id.clone(), status, cancel: cancel.clone() });
        while jobs.len() > KEPT {
            let ended = jobs.iter().position(|job| job.status.borrow().state != State::Running);
            let Some(oldest) = ended else { break };
            jobs.remove(oldest);
        }
        drop(jobs);
        tokio::spawn(run(app.clone(), render, publish, cancel));
    }

    /// Latest first.
    pub fn list(&self) -> Vec<Status> {
        self.jobs().iter().rev().map(|job| job.status.borrow().clone()).collect()
    }

    fn find(&self, id: &str) -> Result<Job> {
        self.jobs().iter().find(|job| job.id == id).cloned().ok_or_else(|| unknown(id))
    }

    /// Status of a job, once it ended or once `patience` ran out.
    pub async fn wait(
        &self,
        id: &str,
        patience: Duration,
        progress: &mpsc::UnboundedSender<Progress>,
    ) -> Result<Status> {
        let mut status = self.find(id)?.status;
        let deadline = Instant::now() + patience;
        loop {
            let now = status.borrow_and_update().clone();
            if now.state != State::Running {
                return Ok(now);
            }
            let _ = progress.send(Progress { value: now.progress, message: now.message.clone() });
            match tokio::time::timeout_at(deadline, status.changed()).await {
                Ok(Ok(())) => {}
                // Out of time, or the job is gone with the runtime.
                _ => return Ok(status.borrow().clone()),
            }
        }
    }

    pub async fn cancel(&self, id: &str) -> Result<Status> {
        let mut job = self.find(id)?;
        job.cancel.notify_one();
        let ended = job.status.wait_for(|status| status.state != State::Running);
        let _ = tokio::time::timeout(Duration::from_secs(10), ended).await;
        let status = job.status.borrow().clone();
        Ok(status)
    }

    /// Same, for a caller that is gone and waits for nothing.
    pub fn abandon(&self, id: &str) {
        if let Ok(job) = self.find(id) {
            job.cancel.notify_one();
        }
    }
}

async fn run(app: App, render: Render, status: watch::Sender<Status>, cancel: Arc<Notify>) {
    let _busy = app.activity.begin();
    let _hold = app.engine.hold();
    let Render { guard, params, output, .. } = render;
    let (sink, mut reported) = mpsc::unbounded_channel::<Progress>();
    let ended = {
        let work = app.hub.request(guard.page, "render", params, Some(sink));
        tokio::pin!(work);
        loop {
            tokio::select! {
                biased;
                () = cancel.notified() => break None,
                Some(progress) = reported.recv() => status.send_modify(|status| {
                    status.progress = progress.value.clamp(0.0, 1.0);
                    status.message = progress.message;
                }),
                answer = &mut work => break Some(answer),
            }
        }
    };
    let file = app.outputs.finished(&output);
    if file.is_none() {
        app.outputs.discard(&output);
    }
    // Before the news: whoever hears of the end may render again at once.
    drop(guard);
    status.send_modify(|status| {
        status.message = None;
        match (ended, file) {
            // Cancelled too late counts as done: the file is there.
            (ended @ (Some(Ok(_)) | None), Some(file)) => {
                status.state = State::Done;
                status.progress = 1.0;
                status.path = file.path;
                status.size = Some(file.size);
                status.output = ended.and_then(Result::ok).map_or(Value::Null, |done| done.data);
            }
            (Some(Ok(_)), None) => {
                status.state = State::Failed;
                status.error =
                    Some(ApiError::internal("The editor finished without delivering the file."));
            }
            (Some(Err(error)), _) => {
                status.state = State::Failed;
                status.error = Some(explain(error));
            }
            (None, None) => status.state = State::Cancelled,
        }
    });
}

fn explain(mut error: ApiError) -> ApiError {
    match error.code.as_ref() {
        "engine_gone" => {
            error.message = "The background editor stopped during the render. The project is safe \
                             in its file. Try again, perhaps at a lower resolution."
                .into();
        }
        "page_gone" => {
            error.message = "The user closed the tab that was rendering, or it lost its \
                             connection. Nothing was written."
                .into();
        }
        _ => {}
    }
    error
}
