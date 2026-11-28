//! Client of the internal CV worker (ai-engine/movelogic_cv/api.py):
//! `POST /v2/reconstruct`, `GET /v2/progress/{job_id}`, `GET /health`, all
//! with the shared `X-MoveLogic-Worker-Key`.

use crate::{
    config::VisionConfig,
    jobs::{Failure, FailureCode, Stage},
    schema::proposal::Version,
};
use reqwest::{
    Client, Response, StatusCode,
    header::HeaderValue,
    multipart::{Form, Part},
    redirect,
};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

const KEY_HEADER: &str = "x-movelogic-worker-key";
/// The highest SceneProposal version the API accepts in the answer; sent
/// only for v3, so a worker that predates it is asked exactly as before.
pub const PROPOSAL_VERSION_HEADER: &str = "x-movelogic-proposal-version";
const MAX_PROPOSAL_BYTES: usize = 4 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 64 * 1024;
const QUICK_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub struct Vision {
    client: Client,
    origin: Arc<str>,
    key: HeaderValue,
    timeout_base: Duration,
    timeout_per_frame: Duration,
    proposal_version: Version,
}

/// One original photo, sent with its file name equal to `frame_id`. Like
/// the app, the API sends it as `application/octet-stream`; the worker
/// recognises the type by its magic bytes.
pub struct FramePart {
    pub frame_id: String,
    pub bytes: Vec<u8>,
}

/// What the worker answered to a reconstruction request.
pub enum Reply {
    /// `200`: the SceneProposal body, not yet validated.
    Proposal(Vec<u8>),
    /// The worker refused the job for good (`422` and other errors).
    Refused(Failure),
    /// `429`/`503`, a connection failure or a timeout: worth another attempt.
    Transient(Failure),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Health {
    Ready,
    Loading,
    Failed,
    Unreachable,
}

impl Health {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ready => "ready",
            Self::Loading => "loading",
            Self::Failed => "failed",
            Self::Unreachable => "unreachable",
        }
    }
}

#[derive(Deserialize)]
struct ErrorBody {
    error: ErrorDetail,
}

#[derive(Deserialize)]
struct ErrorDetail {
    code: Option<String>,
    message: Option<String>,
}

#[derive(Deserialize)]
struct Progress {
    stage: Option<String>,
}

#[derive(Deserialize)]
struct HealthBody {
    status: String,
}

async fn read_limited(mut response: Response, limit: usize) -> Result<Vec<u8>, reqwest::Error> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        if body.len() + chunk.len() > limit {
            break;
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn transport_failure(error: &reqwest::Error) -> Reply {
    if error.is_timeout() {
        Reply::Transient(Failure::new(
            FailureCode::Timeout,
            "the CV worker did not answer in time",
        ))
    } else if error.is_connect() {
        Reply::Transient(Failure::new(
            FailureCode::RecognitionUnavailable,
            "the CV worker is unreachable",
        ))
    } else if error.is_builder() || error.is_redirect() {
        Reply::Refused(Failure::new(
            FailureCode::RecognitionUnavailable,
            format!("the CV worker request failed: {error}"),
        ))
    } else {
        // The connection closed or broke before the whole answer arrived: the worker was restarted or killed
        // mid-job, or the tunnel to it went away. The worker keeps nothing between requests, so another attempt
        // is safe (at most MAX_ATTEMPTS, and a retry goes to a ready fallback).
        Reply::Transient(Failure::new(
            FailureCode::RecognitionUnavailable,
            format!("the connection to the CV worker broke: {error}"),
        ))
    }
}

impl Vision {
    /// The primary worker (`MOVELOGIC_VISION_ORIGIN`).
    pub fn new(config: &VisionConfig) -> Result<Self, reqwest::Error> {
        Self::at(config, &config.origin)
    }

    /// The fallback worker (`MOVELOGIC_VISION_FALLBACK_ORIGIN`), if configured.
    pub fn fallback(config: &VisionConfig) -> Result<Option<Self>, reqwest::Error> {
        config
            .fallback_origin
            .as_deref()
            .map(|origin| Self::at(config, origin))
            .transpose()
    }

    fn at(config: &VisionConfig, origin: &str) -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .redirect(redirect::Policy::none())
            .no_proxy()
            .build()?;
        Ok(Self {
            client,
            origin: origin.into(),
            key: HeaderValue::from_str(&config.worker_key).expect("validated worker key"),
            timeout_base: config.timeout_base,
            timeout_per_frame: config.timeout_per_frame,
            proposal_version: config.proposal_version,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    /// The highest SceneProposal version asked of the worker.
    pub fn proposal_version(&self) -> Version {
        self.proposal_version
    }

    /// Sends a job: part `job` = `{"job_id", "capture"}`, then the frames in
    /// the order of their `order` field.
    pub async fn reconstruct(
        &self,
        job_id: Uuid,
        capture: &serde_json::Value,
        frames: Vec<FramePart>,
    ) -> Reply {
        let timeout = self.timeout_base + self.timeout_per_frame * frames.len() as u32;
        let mut form = Form::new().text(
            "job",
            json!({"job_id": job_id, "capture": capture}).to_string(),
        );
        for frame in frames {
            let part = Part::bytes(frame.bytes)
                .file_name(frame.frame_id)
                .mime_str("application/octet-stream")
                .expect("static MIME type");
            form = form.part("frame", part);
        }
        let mut request = self
            .client
            .post(format!("{}/v2/reconstruct", self.origin))
            .header(KEY_HEADER, self.key.clone());
        if self.proposal_version != Version::V2 {
            request = request.header(PROPOSAL_VERSION_HEADER, self.proposal_version.as_str());
        }
        let sent = request.timeout(timeout).multipart(form).send().await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => return transport_failure(&error),
        };
        let status = response.status();
        if status == StatusCode::OK {
            return match read_limited(response, MAX_PROPOSAL_BYTES + 1).await {
                Ok(body) if body.len() <= MAX_PROPOSAL_BYTES => Reply::Proposal(body),
                Ok(_) => Reply::Refused(Failure::new(
                    FailureCode::Internal,
                    "the CV worker returned an oversized proposal",
                )),
                Err(error) => transport_failure(&error),
            };
        }
        let body = read_limited(response, MAX_ERROR_BYTES)
            .await
            .unwrap_or_default();
        let detail = serde_json::from_slice::<ErrorBody>(&body)
            .ok()
            .map(|b| b.error);
        let message = detail
            .as_ref()
            .and_then(|d| d.message.clone())
            .unwrap_or_else(|| format!("the CV worker answered HTTP {}", status.as_u16()));
        match status {
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE => {
                Reply::Transient(Failure::new(FailureCode::RecognitionUnavailable, message))
            }
            StatusCode::UNPROCESSABLE_ENTITY => {
                let code = match detail.and_then(|d| d.code).as_deref() {
                    Some("UNSUPPORTED_MEDIA") => FailureCode::UnsupportedMedia,
                    _ => FailureCode::InvalidInput,
                };
                Reply::Refused(Failure::new(code, message))
            }
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                tracing::error!("the CV worker rejected MOVELOGIC_WORKER_KEY");
                Reply::Refused(Failure::new(
                    FailureCode::RecognitionUnavailable,
                    "the CV worker rejected the worker key",
                ))
            }
            _ if status.is_server_error() => {
                Reply::Refused(Failure::new(FailureCode::Internal, message))
            }
            _ => Reply::Refused(Failure::new(FailureCode::RecognitionUnavailable, message)),
        }
    }

    /// The stage the worker reports for `job_id`; `None` when it could not
    /// be asked.
    pub async fn progress(&self, job_id: Uuid) -> Option<Option<Stage>> {
        let response = self
            .client
            .get(format!("{}/v2/progress/{job_id}", self.origin))
            .header(KEY_HEADER, self.key.clone())
            .timeout(QUICK_TIMEOUT)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        let progress: Progress =
            serde_json::from_slice(&read_limited(response, 4096).await.ok()?).ok()?;
        Some(
            progress
                .stage
                .and_then(|stage| serde_json::from_value(serde_json::Value::String(stage)).ok()),
        )
    }

    pub async fn health(&self) -> Health {
        let response = self
            .client
            .get(format!("{}/health", self.origin))
            .timeout(QUICK_TIMEOUT)
            .send()
            .await;
        let Ok(response) = response else {
            return Health::Unreachable;
        };
        let body = read_limited(response, 4096).await.unwrap_or_default();
        match serde_json::from_slice::<HealthBody>(&body).map(|b| b.status) {
            Ok(status) if status == "ready" => Health::Ready,
            Ok(status) if status == "loading" => Health::Loading,
            Ok(_) => Health::Failed,
            Err(_) => Health::Unreachable,
        }
    }
}
