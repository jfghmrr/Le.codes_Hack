//! `/health` answers while the process runs; `/ready` only when scans can
//! be processed: the database answers, the data volume takes writes and the
//! CV worker has its models loaded (the primary, or the fallback worker when
//! one is configured).

use crate::{
    jobs::Jobs,
    storage::Storage,
    worker::vision::{Health, Vision},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{sync::Mutex, time::timeout};

const WORKER_CACHE: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(3);

/// When the workers were asked, and their health (primary, fallback).
type WorkerHealth = Option<(Instant, Health, Option<Health>)>;

#[derive(Clone)]
pub struct Readiness {
    jobs: Jobs,
    storage: Storage,
    vision: Vision,
    fallback: Option<Vision>,
    worker: Arc<Mutex<WorkerHealth>>,
}

impl Readiness {
    pub fn new(jobs: Jobs, storage: Storage, vision: Vision, fallback: Option<Vision>) -> Self {
        Self {
            jobs,
            storage,
            vision,
            fallback,
            worker: Arc::default(),
        }
    }

    /// The CV workers' health (primary, fallback), asked at most every five
    /// seconds.
    async fn worker(&self) -> (Health, Option<Health>) {
        let mut cached = self.worker.lock().await;
        if let Some((at, health, fallback)) = *cached
            && at.elapsed() < WORKER_CACHE
        {
            return (health, fallback);
        }
        let health = self.vision.health().await;
        let fallback = match &self.fallback {
            Some(fallback) => Some(fallback.health().await),
            None => None,
        };
        *cached = Some((Instant::now(), health, fallback));
        (health, fallback)
    }

    async fn check(&self) -> (bool, Value) {
        let database = matches!(timeout(CHECK_TIMEOUT, self.jobs.ping()).await, Ok(Ok(())));
        let storage = matches!(
            timeout(CHECK_TIMEOUT, self.storage.check_writable()).await,
            Ok(Ok(()))
        );
        let (worker, fallback) = self.worker().await;
        let ready =
            database && storage && (worker == Health::Ready || fallback == Some(Health::Ready));
        let mut body = json!({
            "status": if ready { "ready" } else { "not_ready" },
            "database": if database { "ok" } else { "unavailable" },
            "storage": if storage { "ok" } else { "unwritable" },
            "worker": worker.as_str(),
        });
        if let Some(fallback) = fallback {
            body["fallback_worker"] = json!(fallback.as_str());
        }
        (ready, body)
    }
}

pub fn routes(readiness: Readiness) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/ready", get(ready))
        .with_state(readiness)
}

async fn ready(State(readiness): State<Readiness>) -> (StatusCode, Json<Value>) {
    match readiness.check().await {
        (true, body) => (StatusCode::OK, Json(body)),
        (false, body) => (StatusCode::SERVICE_UNAVAILABLE, Json(body)),
    }
}
