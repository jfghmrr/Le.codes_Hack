//! `/api/v2/scans`: upload, status, cancel, delete, claim and signed
//! previews. A scan another owner holds answers exactly like a missing one.
//! The routes are thin; [`ScanApi`] holds the logic.

mod media;
mod preview;
mod status;
mod upload;

use crate::{
    auth::{Owner, TokenKey},
    clock::unix_now,
    error::ApiError,
    jobs::{Job, JobState, Jobs},
    schema::{is_frame_id, proposal::Version},
    storage::Storage,
};
use axum::{
    Json, Router,
    extract::{
        DefaultBodyLimit, Multipart, Path, Query, State,
        multipart::MultipartRejection,
        rejection::{PathRejection, QueryRejection},
    },
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use preview::PreviewKey;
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

/// The scan service behind the routes.
#[derive(Clone)]
pub struct ScanApi {
    tokens: TokenKey,
    jobs: Jobs,
    storage: Storage,
    previews: PreviewKey,
    public_url: Arc<str>,
    uploads: Arc<Semaphore>,
    decoders: Arc<Semaphore>,
    wake: Arc<Notify>,
}

impl AsRef<TokenKey> for ScanApi {
    fn as_ref(&self) -> &TokenKey {
        &self.tokens
    }
}

impl ScanApi {
    /// Preview URLs are signed with a key derived from `api_secret`;
    /// `wake` is notified whenever a job is queued.
    pub fn new(
        tokens: TokenKey,
        api_secret: &[u8],
        jobs: Jobs,
        storage: Storage,
        public_url: &str,
        wake: Arc<Notify>,
    ) -> Self {
        Self {
            tokens,
            jobs,
            storage,
            previews: PreviewKey::new(api_secret),
            public_url: public_url.into(),
            uploads: Arc::new(Semaphore::new(UPLOAD_SLOTS)),
            decoders: Arc::new(Semaphore::new(DECODE_SLOTS)),
            wake,
        }
    }

    async fn status(&self, job: &Job, version: Version) -> Result<ScanStatus, ApiError> {
        let position = match job.state {
            JobState::Queued => Some(self.jobs.queue_position(job).await?),
            _ => None,
        };
        ScanStatus::new(
            job,
            position,
            &self.previews,
            &self.public_url,
            unix_now(),
            version,
        )
        .map_err(|error| {
            // Stored proposals were checked in both versions when they arrived.
            tracing::error!(scan = %job.id, %error, "could not serve a stored proposal");
            ApiError::internal("could not serve the scan result")
        })
    }

    /// The job, if it exists and `owner` may see it.
    async fn owned(&self, owner: &Owner, scan_id: &str) -> Result<Job, ApiError> {
        let id = Uuid::parse_str(scan_id).map_err(|_| ApiError::not_found())?;
        match self.jobs.get(id).await? {
            Some(job) if owner.can_access(&job.owner_sid, job.owner_uid.as_deref()) => Ok(job),
            _ => Err(ApiError::not_found()),
        }
    }

    async fn show(
        &self,
        owner: &Owner,
        scan_id: &str,
        version: Version,
    ) -> Result<ScanStatus, ApiError> {
        let job = self.owned(owner, scan_id).await?;
        self.status(&job, version).await
    }

    /// Queued: cancelled now. Running: the result is discarded when the
    /// worker finishes. Ended: unchanged.
    async fn cancel(
        &self,
        owner: &Owner,
        scan_id: &str,
        version: Version,
    ) -> Result<ScanStatus, ApiError> {
        let job = self.owned(owner, scan_id).await?;
        if self.jobs.cancel(job.id).await? == Some(JobState::Cancelled) {
            self.remove_originals(job.id).await;
        }
        let job = self
            .jobs
            .get(job.id)
            .await?
            .ok_or_else(ApiError::not_found)?;
        self.status(&job, version).await
    }

    /// Deletes the job, its frames, previews and result.
    async fn delete(&self, owner: &Owner, scan_id: &str) -> Result<(), ApiError> {
        let job = self.owned(owner, scan_id).await?;
        self.jobs.delete(job.id).await?;
        if let Err(error) = self.storage.scan(job.id).remove().await {
            // The retention sweep removes files whose job is gone.
            tracing::warn!(scan = %job.id, %error, "could not remove scan files");
        }
        Ok(())
    }

    /// After sign-in, scans of the session without an account move to it.
    async fn claim(&self, owner: &Owner) -> Result<u64, ApiError> {
        Ok(self.jobs.claim_guest_scans(owner).await?)
    }

    /// The preview JPEG, when the signature is valid and the scan exists.
    async fn preview(
        &self,
        scan_id: &str,
        frame_id: &str,
        exp: &str,
        sig: &str,
    ) -> Result<Vec<u8>, ApiError> {
        let id = Uuid::parse_str(scan_id).map_err(|_| ApiError::not_found())?;
        let exp = exp.parse::<i64>().map_err(|_| ApiError::not_found())?;
        if !is_frame_id(frame_id) || !self.previews.verify(id, frame_id, exp, sig, unix_now()) {
            return Err(ApiError::not_found());
        }
        // A deleted or expired scan has no previews, even if a file lingers.
        if !self.jobs.existing(&[id]).await?.contains(&id) {
            return Err(ApiError::not_found());
        }
        match tokio::fs::read(self.storage.scan(id).preview(frame_id)).await {
            Ok(bytes) => Ok(bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Err(ApiError::not_found()),
            Err(error) => Err(error.into()),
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

pub fn routes(api: ScanApi) -> Router {
    Router::new()
        .route(
            "/api/v2/scans",
            post(create).layer(DefaultBodyLimit::max(upload::BODY_LIMIT)),
        )
        .route("/api/v2/scans/claim", post(claim))
        .route("/api/v2/scans/{scan_id}", get(show).delete(remove))
        .route("/api/v2/scans/{scan_id}/cancel", post(cancel))
        .route(
            "/api/v2/scans/{scan_id}/frames/{frame_id}/preview",
            get(preview),
        )
        .with_state(api)
}

/// `?proposal_version=N` on every route that answers a `ScanStatus`: the
/// highest SceneProposal version the client reads (contracts/README.md,
/// Extended categories). Without it the result is v2. Other query
/// parameters are ignored, as before.
#[derive(Deserialize)]
struct VersionQuery {
    proposal_version: Option<String>,
}

fn requested(query: Result<Query<VersionQuery>, QueryRejection>) -> Result<Version, ApiError> {
    let Query(query) = query.map_err(|_| ApiError::invalid("malformed query string"))?;
    Version::requested(query.proposal_version.as_deref())
        .map_err(|error| ApiError::invalid(error.to_string()))
}

/// The path segment, or a 404 for one axum cannot decode.
fn segment<T>(path: Result<Path<T>, PathRejection>) -> Result<T, ApiError> {
    path.map(|Path(value)| value)
        .map_err(|_| ApiError::not_found())
}

async fn create(
    State(api): State<ScanApi>,
    owner: Owner,
    query: Result<Query<VersionQuery>, QueryRejection>,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<ScanStatus>), ApiError> {
    let version = requested(query)?;
    let multipart =
        multipart.map_err(|_| ApiError::unsupported_media("expected multipart/form-data"))?;
    let (code, status) = api.upload(&owner, multipart, version).await?;
    Ok((code, Json(status)))
}

async fn show(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
    query: Result<Query<VersionQuery>, QueryRejection>,
) -> Result<Json<ScanStatus>, ApiError> {
    let scan_id = segment(scan_id)?;
    Ok(Json(api.show(&owner, &scan_id, requested(query)?).await?))
}

async fn cancel(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
    query: Result<Query<VersionQuery>, QueryRejection>,
) -> Result<Json<ScanStatus>, ApiError> {
    let scan_id = segment(scan_id)?;
    Ok(Json(api.cancel(&owner, &scan_id, requested(query)?).await?))
}

async fn remove(
    State(api): State<ScanApi>,
    owner: Owner,
    scan_id: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    api.delete(&owner, &segment(scan_id)?).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn claim(
    State(api): State<ScanApi>,
    owner: Owner,
) -> Result<Json<serde_json::Value>, ApiError> {
    Ok(Json(json!({ "claimed": api.claim(&owner).await? })))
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
    let (scan_id, frame_id) = segment(path)?;
    let Ok(Query(PreviewQuery {
        exp: Some(exp),
        sig: Some(sig),
    })) = query
    else {
        return Err(ApiError::not_found());
    };
    let bytes = api.preview(&scan_id, &frame_id, &exp, &sig).await?;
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
