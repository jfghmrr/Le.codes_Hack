//! `POST /api/v2/scans`: part `capture` first, then one part `frame` per
//! declared frame, in declared order, with the file name equal to its
//! `frame_id`. Parts are streamed; every limit holds while reading, and a
//! failed or abandoned upload leaves no files.

use super::{ScanApi, status::ScanStatus};
use crate::{
    auth::Owner,
    capture::{CaptureFrame, MAX_CAPTURE_BYTES, MAX_TOTAL_BYTES, ScanCapture},
    error::ApiError,
    jobs::{Admission, Job, NewJob, Quota},
    media::{self, MediaType, SNIFF_LEN},
    storage::ScanFiles,
};
use axum::{
    Json,
    body::Bytes,
    extract::{
        State,
        multipart::{Field, Multipart, MultipartError, MultipartRejection},
    },
    http::StatusCode,
};
use sha2::{Digest, Sha256};
use std::time::Duration;
use uuid::Uuid;

/// The frames, the capture and room for part headers.
pub const BODY_LIMIT: usize = MAX_TOTAL_BYTES as usize + MAX_CAPTURE_BYTES + 64 * 1024;
/// A client that sends nothing for this long loses its upload.
const IDLE: Duration = Duration::from_secs(30);

fn multipart_error(error: MultipartError) -> ApiError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        ApiError::too_large("upload is larger than the limit")
    } else {
        ApiError::invalid(format!("malformed multipart body: {}", error.body_text()))
    }
}

async fn next_part(multipart: &mut Multipart) -> Result<Option<Field<'_>>, ApiError> {
    tokio::time::timeout(IDLE, multipart.next_field())
        .await
        .map_err(|_| ApiError::timeout("upload stalled"))?
        .map_err(multipart_error)
}

async fn next_chunk(field: &mut Field<'_>) -> Result<Option<Bytes>, ApiError> {
    tokio::time::timeout(IDLE, field.chunk())
        .await
        .map_err(|_| ApiError::timeout("upload stalled"))?
        .map_err(multipart_error)
}

fn refused(quota: Quota) -> ApiError {
    match quota {
        Quota::Active => ApiError::rate_limited("scans already in progress", true, 10),
        Quota::Daily => ApiError::rate_limited("daily scan limit reached", false, 3600),
        Quota::Queue => ApiError::rate_limited("the scan queue is full", true, 30),
    }
}

pub async fn create(
    State(api): State<ScanApi>,
    owner: Owner,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<ScanStatus>), ApiError> {
    let _slot = api
        .uploads
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::rate_limited("too many uploads in progress", true, 2))?;
    let mut multipart =
        multipart.map_err(|_| ApiError::unsupported_media("expected multipart/form-data"))?;
    let capture = read_capture(&mut multipart).await?;
    let request_id = capture.request_id();

    // A repeated request: compare the payload, store nothing.
    if let Some(existing) = api.jobs.by_request(&owner.sid, request_id).await? {
        let digest = receive(&api, &mut multipart, &capture, None).await?;
        return replay(&api, &owner, &existing, &digest).await;
    }
    if let Some(quota) = api.jobs.refusal(&owner).await? {
        return Err(refused(quota));
    }

    let id = Uuid::new_v4();
    let files = api.storage.scan(id);
    files.create().await?;
    let cleanup = files.cleanup_guard();
    let digest = receive(&api, &mut multipart, &capture, Some(&files)).await?;
    let admission = api
        .jobs
        .admit(NewJob {
            id,
            owner: &owner,
            request_id,
            payload_digest: &digest,
            capture: capture.to_json(),
            frames_total: capture.frames().len() as i16,
        })
        .await?;
    match admission {
        Admission::Created(job) => {
            cleanup.keep();
            api.wake.notify_one();
            tracing::info!(scan = %job.id, frames = job.frames_total, "scan queued");
            Ok((StatusCode::ACCEPTED, Json(api.status(&job).await?)))
        }
        // Lost a race with the same request: its files are already stored.
        Admission::Existing(existing) => replay(&api, &owner, &existing, &digest).await,
        Admission::Refused(quota) => Err(refused(quota)),
    }
}

/// The same owner, `request_id` and payload get the existing scan; anything
/// else under that `request_id` is a conflict.
async fn replay(
    api: &ScanApi,
    owner: &Owner,
    existing: &Job,
    digest: &str,
) -> Result<(StatusCode, Json<ScanStatus>), ApiError> {
    if existing.payload_digest != digest
        || !owner.can_access(&existing.owner_sid, existing.owner_uid.as_deref())
    {
        return Err(ApiError::conflict(
            "request_id was already used for a different upload",
        ));
    }
    Ok((StatusCode::OK, Json(api.status(existing).await?)))
}

async fn read_capture(multipart: &mut Multipart) -> Result<ScanCapture, ApiError> {
    let mut field = next_part(multipart)
        .await?
        .ok_or_else(|| ApiError::invalid("missing capture part"))?;
    if field.name() != Some("capture") {
        return Err(ApiError::invalid("the first part must be capture"));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = next_chunk(&mut field).await? {
        if bytes.len() + chunk.len() > MAX_CAPTURE_BYTES {
            return Err(ApiError::too_large("capture is larger than 16 KiB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(ScanCapture::parse(&bytes)?)
}

/// Reads every declared frame. With `files`, stores the original and its
/// preview; without, only hashes. Returns the payload digest: sha256 over
/// the canonical capture JSON and each frame's sha256.
async fn receive(
    api: &ScanApi,
    multipart: &mut Multipart,
    capture: &ScanCapture,
    files: Option<&ScanFiles>,
) -> Result<String, ApiError> {
    let mut digest = Sha256::new();
    digest.update(b"movelogic-scan-v2\n");
    digest.update(serde_json::to_vec(&capture.to_json()).expect("capture serializes"));
    for frame in capture.frames() {
        let mut field = next_part(multipart)
            .await?
            .ok_or_else(|| ApiError::invalid(format!("missing frame part {}", frame.frame_id())))?;
        if field.name() != Some("frame") || field.file_name() != Some(frame.frame_id()) {
            return Err(ApiError::invalid(format!(
                "expected part frame with file name {}",
                frame.frame_id()
            )));
        }
        let sha = receive_frame(api, &mut field, frame, files).await?;
        digest.update(format!("\n{}:{}", frame.frame_id(), hex::encode(sha)));
    }
    if next_part(multipart).await?.is_some() {
        return Err(ApiError::invalid("more parts than declared frames"));
    }
    Ok(hex::encode(digest.finalize()))
}

async fn receive_frame(
    api: &ScanApi,
    field: &mut Field<'_>,
    frame: &CaptureFrame,
    files: Option<&ScanFiles>,
) -> Result<[u8; 32], ApiError> {
    let frame_id = frame.frame_id();
    let declared = frame.byte_size();
    let mut incoming = match files {
        Some(files) => Some(files.incoming(&files.original(frame_id, "upload")).await?),
        None => None,
    };
    let mut sha = Sha256::new();
    let mut head = Vec::with_capacity(SNIFF_LEN);
    let mut media = None;
    let mut received = 0_u64;
    while let Some(chunk) = next_chunk(field).await? {
        received += chunk.len() as u64;
        if received > declared {
            return Err(ApiError::invalid(format!(
                "frame {frame_id} is longer than its byte_size"
            )));
        }
        if media.is_none() {
            let take = (SNIFF_LEN - head.len()).min(chunk.len());
            head.extend_from_slice(&chunk[..take]);
            if head.len() == SNIFF_LEN {
                media = Some(sniff(&head, frame_id)?);
            }
        }
        sha.update(&chunk);
        if let Some(incoming) = incoming.as_mut() {
            incoming.write(&chunk).await?;
        }
    }
    let media = match media {
        Some(media) => media,
        None => sniff(&head, frame_id)?,
    };
    if received != declared {
        return Err(ApiError::invalid(format!(
            "frame {frame_id} has {received} bytes, byte_size says {declared}"
        )));
    }
    if let (Some(files), Some(incoming)) = (files, incoming) {
        let original = files.original(frame_id, media.extension());
        incoming.commit(&original).await?;
        let permit = api
            .decoders
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| ApiError::internal("decoder closed"))?;
        let preview = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            media::make_preview(&original, media)
        })
        .await
        .map_err(|_| ApiError::internal("decoder task failed"))??;
        files.write(&files.preview(frame_id), &preview).await?;
    }
    Ok(sha.finalize().into())
}

fn sniff(head: &[u8], frame_id: &str) -> Result<MediaType, ApiError> {
    MediaType::sniff(head).ok_or_else(|| {
        ApiError::unsupported_media(format!("frame {frame_id} is not JPEG, PNG or WebP"))
    })
}
