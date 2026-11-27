//! `POST /api/v2/planner/plan` and `/api/v2/planner/sequence`: the planner
//! behind authentication, two searches at a time, off the async threads.

use crate::{
    auth::{Owner, TokenKey},
    error::ApiError,
    planner::{self, PlanRequest, PlanResult, SequenceRequest},
};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRef, rejection::JsonRejection},
    http::StatusCode,
    routing::post,
};
use tokio::sync::Semaphore;

const BODY_LIMIT: usize = 16 * 1024;

static PLANNER_SLOTS: Semaphore = Semaphore::const_new(2);

pub fn routes<S>() -> Router<S>
where
    TokenKey: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route("/api/v2/planner/plan", post(plan))
        .route("/api/v2/planner/sequence", post(sequence))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

/// Maps axum's JSON rejections onto the contract's error codes.
pub fn json_rejection(rejection: JsonRejection) -> ApiError {
    match rejection.status() {
        StatusCode::PAYLOAD_TOO_LARGE => ApiError::too_large("request body too large"),
        StatusCode::UNSUPPORTED_MEDIA_TYPE => {
            ApiError::unsupported_media("expected Content-Type: application/json")
        }
        StatusCode::UNPROCESSABLE_ENTITY => ApiError::unprocessable(rejection.body_text()),
        _ => ApiError::invalid(rejection.body_text()),
    }
}

async fn run<F>(search: F) -> Result<Json<PlanResult>, ApiError>
where
    F: FnOnce() -> PlanResult + Send + 'static,
{
    let slot = PLANNER_SLOTS
        .try_acquire()
        .map_err(|_| ApiError::rate_limited("planner is busy", true, 1))?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        Json(search())
    })
    .await
    .map_err(|_| ApiError::internal("planner task failed"))
}

async fn plan(
    _owner: Owner,
    request: Result<Json<PlanRequest>, JsonRejection>,
) -> Result<Json<PlanResult>, ApiError> {
    let Json(request) = request.map_err(json_rejection)?;
    run(move || planner::plan(request)).await
}

async fn sequence(
    _owner: Owner,
    request: Result<Json<SequenceRequest>, JsonRejection>,
) -> Result<Json<PlanResult>, ApiError> {
    let Json(request) = request.map_err(json_rejection)?;
    run(move || planner::plan_sequence(request)).await
}
