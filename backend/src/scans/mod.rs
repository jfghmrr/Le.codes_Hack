//! `/api/v2/scans`: upload, status, cancel, delete, claim and signed
//! previews. A scan another owner holds answers exactly like a missing one.

mod status;
mod upload;

use crate::{
    auth::{Owner, TokenKey},
    clock::unix_now,
    error::ApiError,
    jobs::{Job, JobState, Jobs},
    preview::PreviewKey,
    schema::is_frame_id,
    storage::Storage,
};
use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, FromRef, Path, Query, State,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;
use status::ScanStatus;
use std::{io, sync::Arc};
use tokio::sync::{Notify, Semaphore};
use uuid::Uuid;

/// Uploads read at the same time.
const UPLOAD_SLOTS: usize = 8;
/// Photos decoded at the same time; each may need a few hundred MB.
const DECODE_SLOTS: usize = 2;

/// What the scan routes share.
#[derive(Clone)]
pub struct ScanApi {
    jobs: Jobs,
    storage: Storage,
    previews: PreviewKey,
    public_url: Arc<str>,
    uploads: Arc<Semaphore>,
    decoders: Arc<Semaphore>,
    wake: Arc<Notify>,
}

impl ScanApi {
    /// `wake` is notified whenever a job is queued.
    pub fn new(
        jobs: Jobs,
        storage: Storage,
        previews: PreviewKey,
        public_url: &str,
        wake: Arc<Notify>,
    ) -> Self {
        Self {
            jobs,
            storage,
            previews,
            public_url: public_url.into(),
            uploads: Arc::new(Semaphore::new(UPLOAD_SLOTS)),
            decoders: Arc::new(Semaphore::new(DECODE_SLOTS)),
            wake,
        }
    }

    async fn status(&self, job: &Job) -> Result<ScanStatus, ApiError> {
        let position = match job.state {
            JobState::Queued => Some(self.jobs.queue_position(job).await?),
            _ => None,
        };
        Ok(ScanStatus::new(
            job,
            position,
            &self.previews,
            &self.public_url,
            unix_now(),
        ))
    }

    /// The job, if it exists and `owner` may see it.
    async fn owned(
        &self,
        owner: &Owner,
        scan_id: Result<Path<String>, PathRejection>,
    ) -> Result<Job, ApiError> {
        let Ok(Path(scan_id)) = scan_id else {
            return Err(ApiError::not_found());
        };
        let id = Uuid::parse_str(&scan_id).map_err(|_| ApiError::not_found())?;
        match self.jobs.get(id).await? {
            Some(job) if owner.can_access(&job.owner_sid, job.owner_uid.as_deref()) => Ok(job),
            _ => Err(ApiError::not_found()),
        }
    }

    async fn remove_originals(&self, id: Uuid) {
        match self.storage.scan(id).remove_originals().await {
            Ok(()) => {
                if let Err(error) = self.jobs.mark_originals_deleted(id).await {
                    tracing::warn!(scan = %id, %error, "could not record removed originals");
                }
            }
            Err(error) => tracing::warn!(scan = %id, %error, "could not remove originals"),
        }
    }
}

pub fn routes<S>() -> Router<S>
where
    ScanApi: FromRef<S>,
    TokenKey: FromRef<S>,
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route(
            "/api/v2/scans",
            post(upload::create).layer(DefaultBodyLimit::max(upload::BODY_LIMIT)),
        )
        .route("/api/v2/scans/claim", post(claim))
        .route("/api/v2/scans/{scan_id}", get(show).delete(remove))
        .route("/api/v2/scans/{scan_id}/cancel", post(cancel))
        .route(
            "/api/v2/scans/{scan_id}/frames/{frame_id}/preview",
            get(preview),
        )
}

async fn show(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
) -> Result<Json<ScanStatus>, ApiError> {
    let job = api.owned(&owner, scan_id).await?;
    Ok(Json(api.status(&job).await?))
}

/// Queued: cancelled now. Running: the result is discarded when the worker
/// finishes. Ended: unchanged.
async fn cancel(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
) -> Result<Json<ScanStatus>, ApiError> {
    let job = api.owned(&owner, scan_id).await?;
    if api.jobs.cancel(job.id).await? == Some(JobState::Cancelled) {
        api.remove_originals(job.id).await;
    }
    let job = api
        .jobs
        .get(job.id)
        .await?
        .ok_or_else(ApiError::not_found)?;
    Ok(Json(api.status(&job).await?))
}

/// Deletes the job, its frames, previews and result.
async fn remove(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let job = api.owned(&owner, scan_id).await?;
    api.jobs.delete(job.id).await?;
    if let Err(error) = api.storage.scan(job.id).remove().await {
        // The retention sweep removes files whose job is gone.
        tracing::warn!(scan = %job.id, %error, "could not remove scan files");
    }
    Ok(StatusCode::NO_CONTENT)
}

/// After sign-in, scans of the session without an account move to it.
async fn claim(
    State(api): State<ScanApi>,
    owner: Owner,
) -> Result<Json<serde_json::Value>, ApiError> {
    let claimed = api.jobs.claim_guest_scans(&owner).await?;
    Ok(Json(json!({ "claimed": claimed })))
}

#[derive(Deserialize)]
struct PreviewQuery {
    exp: Option<String>,
    sig: Option<String>,
}

/// No bearer token: the signature in the URL is the permission.
async fn preview(
    State(api): State<ScanApi>,
    path: Result<Path<(String, String)>, PathRejection>,
    query: Result<Query<PreviewQuery>, QueryRejection>,
) -> Result<Response, ApiError> {
    let (
        Ok(Path((scan_id, frame_id))),
        Ok(Query(PreviewQuery {
            exp: Some(exp),
            sig: Some(sig),
        })),
    ) = (path, query)
    else {
        return Err(ApiError::not_found());
    };
    let id = Uuid::parse_str(&scan_id).map_err(|_| ApiError::not_found())?;
    let exp = exp.parse::<i64>().map_err(|_| ApiError::not_found())?;
    if !is_frame_id(&frame_id) || !api.previews.verify(id, &frame_id, exp, &sig, unix_now()) {
        return Err(ApiError::not_found());
    }
    if api.jobs.get(id).await?.is_none() {
        return Err(ApiError::not_found());
    }
    let bytes = match tokio::fs::read(api.storage.scan(id).preview(&frame_id)).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(ApiError::not_found()),
        Err(error) => return Err(error.into()),
    };
    Ok((
        [
            (header::CONTENT_TYPE, HeaderValue::from_static("image/jpeg")),
            (
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=600"),
            ),
            (
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ),
        ],
        bytes,
    )
        .into_response())
}
