mod planner;
mod scan;

use axum::{
    Json, Router,
    extract::DefaultBodyLimit,
    http::{HeaderValue, Method, StatusCode, header::CONTENT_TYPE},
    routing::{get, post},
};
use planner::{PlanRequest, PlanResult, SequenceRequest};
use tokio::sync::Semaphore;
use tower_http::cors::CorsLayer;

static PLANNER_SLOTS: Semaphore = Semaphore::const_new(2);

async fn sequence(Json(request): Json<SequenceRequest>) -> Result<Json<PlanResult>, StatusCode> {
    let slot = PLANNER_SLOTS
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        Json(planner::plan_sequence(request))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

async fn plan(Json(request): Json<PlanRequest>) -> Result<Json<PlanResult>, StatusCode> {
    let slot = PLANNER_SLOTS
        .try_acquire()
        .map_err(|_| StatusCode::TOO_MANY_REQUESTS)?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        Json(planner::plan(request))
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let addr = std::env::var("MOVELOGIC_LISTEN").unwrap_or_else(|_| "127.0.0.1:7318".into());
    let db = match std::env::var("DATABASE_URL") {
        Ok(url) => {
            let pool = sqlx::postgres::PgPoolOptions::new()
                .max_connections(6)
                .connect(&url)
                .await?;
            sqlx::migrate!().run(&pool).await?;
            Some(pool)
        }
        Err(std::env::VarError::NotPresent) => None,
        Err(error) => return Err(error.into()),
    };
    let mut router = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route(
            "/ready",
            get(move || async move {
                match db {
                    Some(db) if sqlx::query("SELECT 1").execute(&db).await.is_ok() => {
                        StatusCode::OK
                    }
                    _ => StatusCode::SERVICE_UNAVAILABLE,
                }
            }),
        )
        .route(
            "/api/v1/planner",
            post(plan).layer(DefaultBodyLimit::max(16 * 1024)),
        )
        .route(
            "/api/v1/planner/sequence",
            post(sequence).layer(DefaultBodyLimit::max(16 * 1024)),
        );
    if let Ok(worker) = std::env::var("MOVELOGIC_VISION_ORIGIN") {
        router = router.merge(scan::routes(worker)?);
    }
    if let Ok(origin) = std::env::var("MOVELOGIC_BROWSER_ORIGIN") {
        router = router.layer(
            CorsLayer::new()
                .allow_origin(origin.parse::<HeaderValue>()?)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers([CONTENT_TYPE]),
        );
    }
    let listener = tokio::net::TcpListener::bind(addr).await?;
    eprintln!("MoveLogic API listening on {}", listener.local_addr()?);
    axum::serve(listener, router).await?;
    Ok(())
}
