//! MoveLogic API v2: authenticated planner and durable scan jobs in front of
//! the internal CV worker. contracts/README.md is the specification.

pub mod auth;
mod capture;
pub mod clock;
pub mod config;
pub mod error;
mod gc;
mod health;
mod jobs;
mod media;
mod planner;
mod planner_api;
mod preview;
mod proposal;
mod scans;
mod schema;
mod storage;
mod vision;
mod worker;

use auth::TokenKey;
use axum::{
    Router,
    extract::FromRef,
    http::{HeaderValue, Method, header},
    response::IntoResponse,
};
use config::{Config, WorkerConfig};
use error::ApiError;
use health::Readiness;
use jobs::Jobs;
use preview::PreviewKey;
use scans::ScanApi;
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{sync::Arc, time::Duration};
use storage::Storage;
use tokio::{
    sync::{Notify, watch},
    task::JoinHandle,
};
use tower_http::{
    catch_panic::CatchPanicLayer,
    cors::{AllowOrigin, CorsLayer},
};
use vision::Vision;
use worker::Runner;

pub type StartError = Box<dyn std::error::Error + Send + Sync>;

/// What request handlers share.
#[derive(Clone)]
struct AppState {
    tokens: TokenKey,
    scans: ScanApi,
    readiness: Readiness,
}

impl FromRef<AppState> for TokenKey {
    fn from_ref(state: &AppState) -> Self {
        state.tokens.clone()
    }
}

impl FromRef<AppState> for ScanApi {
    fn from_ref(state: &AppState) -> Self {
        state.scans.clone()
    }
}

impl FromRef<AppState> for Readiness {
    fn from_ref(state: &AppState) -> Self {
        state.readiness.clone()
    }
}

/// The assembled service: routes, job runner and retention sweep.
pub struct App {
    state: AppState,
    cors_origins: Vec<HeaderValue>,
    pool: PgPool,
    jobs: Jobs,
    storage: Storage,
    runner: Arc<Runner>,
    wake: Arc<Notify>,
    worker: WorkerConfig,
}

impl App {
    /// Connects to PostgreSQL, applies migrations and opens the data volume.
    pub async fn new(config: &Config) -> Result<Self, StartError> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(Duration::from_secs(5))
            .connect_with(config.database.clone())
            .await?;
        sqlx::migrate!().run(&pool).await?;
        let storage = Storage::open(&config.data_dir).await?;
        let jobs = Jobs::new(pool.clone());
        let vision = Vision::new(&config.vision)?;
        let wake = Arc::new(Notify::new());
        let scans = ScanApi::new(
            jobs.clone(),
            storage.clone(),
            PreviewKey::new(&config.api_secret),
            &config.public_url,
            Arc::clone(&wake),
        );
        let runner = Arc::new(Runner::new(
            jobs.clone(),
            storage.clone(),
            vision.clone(),
            config.worker.clone(),
            config.vision.progress_interval,
        ));
        Ok(Self {
            state: AppState {
                tokens: TokenKey::new(&config.api_secret),
                scans,
                readiness: Readiness::new(jobs.clone(), storage.clone(), vision),
            },
            cors_origins: config.cors_origins.clone(),
            pool,
            jobs,
            storage,
            runner,
            wake,
            worker: config.worker.clone(),
        })
    }

    pub fn router(&self) -> Router {
        let router = Router::new()
            .merge(health::routes())
            .merge(planner_api::routes())
            .merge(scans::routes())
            .fallback(|| async { ApiError::not_found() })
            .method_not_allowed_fallback(|| async { ApiError::method_not_allowed() })
            .with_state(self.state.clone())
            .layer(CatchPanicLayer::custom(|_| {
                tracing::error!("request handler panicked");
                ApiError::internal("internal error").into_response()
            }));
        if self.cors_origins.is_empty() {
            return router;
        }
        router.layer(
            CorsLayer::new()
                .allow_origin(AllowOrigin::list(self.cors_origins.clone()))
                .allow_methods([Method::GET, Method::POST, Method::DELETE])
                .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE])
                .max_age(Duration::from_secs(600)),
        )
    }

    /// Starts the job runner and the hourly retention sweep. They stop when
    /// `shutdown` turns true; a job in progress goes back to the queue.
    pub fn spawn_background(&self, shutdown: watch::Receiver<bool>) -> Vec<JoinHandle<()>> {
        let mut tasks = self.spawn_workers(shutdown.clone());
        tasks.push(tokio::spawn(gc::run(
            self.jobs.clone(),
            self.storage.clone(),
            self.worker.gc_interval,
            shutdown,
        )));
        tasks
    }

    /// Starts only the job runner.
    pub fn spawn_workers(&self, shutdown: watch::Receiver<bool>) -> Vec<JoinHandle<()>> {
        self.runner.spawn(Arc::clone(&self.wake), shutdown)
    }

    /// The database pool, for tests and tooling.
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }
}
