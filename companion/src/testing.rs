//! A Companion in a temporary directory, and pages made of closures.

use std::collections::HashMap;
use std::path::Path;

use serde_json::Value;
use tokio::sync::mpsc;

use crate::app::App;
use crate::config::Config;
use crate::error::Result;
use crate::hub::{
    Access, CommandResult, CredentialId, FromPage, PageHello, PageId, Progress, ProjectBrief, Role,
    ToPage,
};

/// Everything under `dir`: it is the one allowed root, projects and renders go
/// to `dir/SelfCut`, private state to `dir/.state`.
pub fn app(dir: &Path) -> App {
    App::new(Config::isolated(dir))
}

/// Connect a page that answers with `handler(method, params, progress)`. A
/// cancelled request is the returned future being dropped. `app.hub.remove(id)`
/// disconnects it.
pub fn page<F, Fut>(app: &App, role: Role, handler: F) -> PageId
where
    F: Fn(String, Value, mpsc::UnboundedSender<Progress>) -> Fut + Send + 'static,
    Fut: Future<Output = Result<CommandResult>> + Send + 'static,
{
    let hello = PageHello {
        role,
        access: Access::Edit,
        app_version: "test".into(),
        project: (role == Role::Tab).then(|| brief("tab-project")),
    };
    let (id, mut outbox) = app.hub.attach(hello, CredentialId(0));
    let hub = app.hub.clone();
    tokio::spawn(async move {
        let mut running = HashMap::new();
        while let Some(message) = outbox.recv().await {
            match message {
                ToPage::Request { id: request, method, params } => {
                    let (progress, mut reported) = mpsc::unbounded_channel();
                    let work = handler(method, params, progress);
                    let hub = hub.clone();
                    let task = tokio::spawn(async move {
                        tokio::pin!(work);
                        let outcome = loop {
                            tokio::select! {
                                biased;
                                Some(progress) = reported.recv() => {
                                    hub.receive(id, FromPage::Progress { id: request, progress });
                                }
                                outcome = &mut work => break outcome,
                            }
                        };
                        while let Ok(progress) = reported.try_recv() {
                            hub.receive(id, FromPage::Progress { id: request, progress });
                        }
                        let (result, error) = match outcome {
                            Ok(result) => (Some(result), None),
                            Err(error) => (None, Some(error)),
                        };
                        hub.receive(id, FromPage::Response { id: request, result, error });
                    });
                    running.insert(request, task);
                }
                ToPage::Cancel { id } => {
                    if let Some(task) = running.remove(&id) {
                        task.abort();
                    }
                }
                ToPage::Agents { .. } => {}
            }
        }
    });
    id
}

pub fn brief(id: &str) -> ProjectBrief {
    ProjectBrief { id: id.into(), name: id.into(), duration_ms: 0.0, clips: 0, revision: 0 }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::error::ApiError;

    #[tokio::test]
    async fn a_request_reaches_the_page_and_its_answer_comes_back() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(dir.path());
        let page = page(&app, Role::Tab, |method, params, progress| async move {
            progress.send(Progress { value: 0.5, message: None }).unwrap();
            match method.as_str() {
                "command" => Ok(CommandResult { data: params, ..Default::default() }),
                _ => Err(ApiError::new("unknown_method", "no")),
            }
        });
        let (sink, mut progress) = mpsc::unbounded_channel();
        let answer = app.hub.request(page, "command", json!({"a": 1}), Some(sink)).await.unwrap();
        assert_eq!(answer.data, json!({"a": 1}));
        assert_eq!(progress.recv().await.unwrap().value, 0.5);
        let error = app.hub.request(page, "nope", json!({}), None).await.unwrap_err();
        assert_eq!(error.code, "unknown_method");
    }

    #[tokio::test]
    async fn dropping_a_request_cancels_it_and_a_lost_page_fails_it() {
        struct Dropped(Arc<AtomicBool>);
        impl Drop for Dropped {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let app = app(dir.path());
        let dropped = Arc::new(AtomicBool::new(false));
        let seen = dropped.clone();
        let page = page(&app, Role::Engine, move |_, _, _| {
            let guard = Dropped(seen.clone());
            async move {
                let _guard = guard;
                std::future::pending().await
            }
        });
        let request = app.hub.request(page, "render", json!({}), None);
        assert!(tokio::time::timeout(Duration::from_millis(50), request).await.is_err());
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(dropped.load(Ordering::SeqCst));
        assert!(!app.hub.is_working(page));

        let hub = app.hub.clone();
        let waiting =
            tokio::spawn(async move { hub.request(page, "render", json!({}), None).await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        app.hub.remove(page);
        assert_eq!(waiting.await.unwrap().unwrap_err().code, "engine_gone");
        assert_eq!(
            app.hub.request(page, "x", json!({}), None).await.unwrap_err().code,
            "page_gone"
        );
    }

    #[tokio::test]
    async fn a_faked_engine_resolves_through_its_closure() {
        let dir = tempfile::tempdir().unwrap();
        let app = app(dir.path());
        let weak = app.clone();
        app.engine.fake(move || {
            let app = weak.clone();
            async move { Ok(page(&app, Role::Engine, |_, _, _| async { Ok(Default::default()) })) }
        });
        let id = app.engine.ensure().await.unwrap();
        assert_eq!(app.hub.page(id).unwrap().role, Role::Engine);
    }
}
