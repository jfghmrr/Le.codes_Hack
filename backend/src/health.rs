//! `/health` answers while the process runs; `/ready` only when scans can
//! be processed: the database answers, the data volume takes writes and the
//! CV worker has its models loaded.

use crate::{
    jobs::Jobs,
    storage::Storage,
    vision::{Health, Vision},
};
use axum::{
    Json, Router,
    extract::{FromRef, State},
    http::StatusCode,
    routing::get,
};
use serde_json::{Value, json};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{sync::Mutex, time::timeout};

const WORKER_CACHE: Duration = Duration::from_secs(5);
const CHECK_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Clone)]
pub struct Readiness {
    jobs: Jobs,
    storage: Storage,
    vision: Vision,
    worker: Arc<Mutex<Option<(Instant, Health)>>>,
}

impl Readiness {
    pub fn new(jobs: Jobs, storage: Storage, vision: Vision) -> Self {
        Self {
            jobs,
            storage,
            vision,
            worker: Arc::default(),
        }
    }

    /// The CV worker's health, asked at most every five seconds.
    async fn worker(&self) -> Health {
        let mut cached = self.worker.lock().await;
        if let Some((at, health)) = *cached
            && at.elapsed() < WORKER_CACHE
        {
            return health;
        }
        let health = self.vision.health().await;
        *cached = Some((Instant::now(), health));
        health
    }

    async fn check(&self) -> (bool, Value) {
        let database = matches!(timeout(CHECK_TIMEOUT, self.jobs.ping()).await, Ok(Ok(())));
        let storage = matches!(
            timeout(CHECK_TIMEOUT, self.storage.check_writable()).await,
            Ok(Ok(()))
        );
        let worker = self.worker().await;
        let ready = database && storage && worker == Health::Ready;
        let body = json!({
            "status": if ready { "ready" } else { "not_ready" },
            "database": if database { "ok" } else { "unavailable" },
            "storage": if storage { "ok" } else { "unwritable" },
            "worker": worker.as_str(),
        });
        (ready, body)
    }
}

pub fn routes<S>() -> Router<S>
where
    Readiness: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/ready", get(ready))
}

async fn ready(State(readiness): State<Readiness>) -> (StatusCode, Json<Value>) {
    match readiness.check().await {
        (true, body) => (StatusCode::OK, Json(body)),
        (false, body) => (StatusCode::SERVICE_UNAVAILABLE, Json(body)),
    }
}
