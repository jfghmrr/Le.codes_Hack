//! MoveLogic API v2: authenticated planner and durable scan jobs in front of
//! the internal CV worker. contracts/README.md is the specification.
//!
//! Each route group owns its state; this module only assembles them.

pub mod auth;
pub mod clock;
pub mod config;
pub mod error;
mod health;
mod jobs;
mod planner;
mod scans;
mod schema;
mod storage;
mod worker;

/// The SceneProposal version a client or the CV worker is asked for.
pub use schema::proposal::Version as ProposalVersion;

use auth::TokenKey;
use axum::{
    Router,
    http::{HeaderValue, Method, header},
    response::IntoResponse,
};
use config::Config;
use error::ApiError;
use health::Readiness;
use jobs::Jobs;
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
use worker::{Runner, vision::Vision};

pub type StartError = Box<dyn std::error::Error + Send + Sync>;

/// The assembled service: routes, job runner and retention sweep.
pub struct App {
    tokens: TokenKey,
    scans: ScanApi,
    readiness: Readiness,
    cors_origins: Vec<HeaderValue>,
    pool: PgPool,
    runner: Arc<Runner>,
    wake: Arc<Notify>,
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
        let fallback = Vision::fallback(&config.vision)?;
        let tokens = TokenKey::new(&config.api_secret);
        let wake = Arc::new(Notify::new());
        Ok(Self {
            scans: ScanApi::new(
                tokens.clone(),
                &config.api_secret,
                jobs.clone(),
                storage.clone(),
                &config.public_url,
                Arc::clone(&wake),
            ),
            readiness: Readiness::new(
                jobs.clone(),
                storage.clone(),
                vision.clone(),
                fallback.clone(),
            ),
            runner: Arc::new(Runner::new(
                jobs,
                storage,
                vision,
                fallback,
                config.worker.clone(),
                config.vision.progress_interval,
            )),
            tokens,
            cors_origins: config.cors_origins.clone(),
            pool,
            wake,
        })
    }

    pub fn router(&self) -> Router {
        let router = Router::new()
            .merge(health::routes(self.readiness.clone()))
            .merge(planner::routes(self.tokens.clone()))
            .merge(scans::routes(self.scans.clone()))
            .fallback(|| async { ApiError::not_found() })
            .method_not_allowed_fallback(|| async { ApiError::method_not_allowed() })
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
        tasks.push(self.runner.spawn_sweep(shutdown));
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
