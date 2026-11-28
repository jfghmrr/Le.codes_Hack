//! `ScanStatus` (contracts/scan-status.schema.json) for a job.

use super::preview::PreviewKey;
use crate::{
    clock::{rfc3339, rfc3339_unix},
    jobs::{FailureCode, Job, JobState, Stage},
    schema::{
        capture::ScanCapture,
        proposal::{self, ProposalError, Version},
    },
};
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

#[derive(Debug, Serialize)]
pub struct ScanStatus {
    schema_version: u8,
    scan_id: Uuid,
    state: JobState,
    stage: Option<Stage>,
    frames_total: i16,
    #[serde(skip_serializing_if = "Option::is_none")]
    queue_position: Option<i64>,
    created_at: String,
    updated_at: String,
    poll_after_ms: u32,
    error: Option<StatusError>,
    result: Option<Value>,
    previews: Vec<PreviewLink>,
}

#[derive(Debug, Serialize)]
struct StatusError {
    code: FailureCode,
    retryable: bool,
    message: String,
}

#[derive(Debug, Serialize)]
struct PreviewLink {
    frame_id: String,
    url: String,
    expires_at: String,
}

impl ScanStatus {
    /// `queue_position` is only reported for queued jobs. The result is
    /// served in the SceneProposal `version` the client accepts.
    pub fn new(
        job: &Job,
        queue_position: Option<i64>,
        previews: &PreviewKey,
        public_url: &str,
        now: i64,
        version: Version,
    ) -> Result<Self, ProposalError> {
        let poll_after_ms = match job.state {
            JobState::Queued => 2000,
            JobState::Running => 1500,
            _ => 0,
        };
        let error = match job.state {
            JobState::Failed | JobState::Cancelled => {
                job.failure.as_ref().map(|failure| StatusError {
                    code: failure.code,
                    retryable: failure.code.retryable(),
                    message: failure.message.clone(),
                })
            }
            _ => None,
        };
        let links = ScanCapture::from_stored(&job.capture)
            .map(|capture| {
                capture
                    .frames()
                    .map(|(frame_id, _)| {
                        let signed = previews.url(public_url, job.id, frame_id, now);
                        PreviewLink {
                            frame_id: frame_id.to_owned(),
                            url: signed.url,
                            expires_at: rfc3339_unix(signed.expires_at),
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        let result = match &job.result {
            Some(stored) if job.state == JobState::Ready => Some(proposal::serve(stored, version)?),
            _ => None,
        };
        Ok(Self {
            schema_version: 2,
            scan_id: job.id,
            state: job.state,
            stage: if job.state == JobState::Running {
                job.stage
            } else {
                None
            },
            frames_total: job.frames_total,
            queue_position: queue_position.filter(|_| job.state == JobState::Queued),
            created_at: rfc3339(job.created_at),
            updated_at: rfc3339(job.updated_at),
            poll_after_ms,
            error,
            result,
            previews: links,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jobs::Failure;
    use serde_json::json;
    use time::OffsetDateTime;

    fn job(state: JobState) -> Job {
        Job {
            id: Uuid::from_u128(1),
            owner_sid: "s".into(),
            owner_uid: None,
            payload_digest: "0".repeat(64),
            capture: json!({
                "schema_version": 2,
                "request_id": "3f2b8c1e-5d4a-4c7b-9e21-0a6f4d2c8b17",
                "frames": [
                    {"frame_id": "f0", "order": 0, "source": "camera", "byte_size": 10},
                    {"frame_id": "f1", "order": 1, "source": "camera", "byte_size": 10}
                ]
            }),
            frames_total: 2,
            state,
            stage: Some(Stage::Depth),
            result: None,
            failure: None,
            created_at: OffsetDateTime::from_unix_timestamp(1_795_000_000).unwrap(),
            updated_at: OffsetDateTime::from_unix_timestamp(1_795_000_005).unwrap(),
        }
    }

    fn render(job: &Job, position: Option<i64>) -> Value {
        render_as(job, position, Version::V2)
    }

    fn render_as(job: &Job, position: Option<i64>, version: Version) -> Value {
        let key = PreviewKey::new(&[7; 32]);
        serde_json::to_value(
            ScanStatus::new(
                job,
                position,
                &key,
                "https://api.example",
                1_795_000_010,
                version,
            )
            .unwrap(),
        )
        .unwrap()
    }

    fn fixture(name: &str) -> Value {
        let path = format!(
            "{}/../contracts/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        );
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    #[test]
    fn a_stored_v3_result_is_served_as_v2_unless_v3_is_asked_for() {
        let stored = proposal::validate(
            fixture("scene-proposal-v3.valid.json")
                .to_string()
                .as_bytes(),
            &["f0", "f1"],
        )
        .unwrap();
        let v2 = proposal::validate(
            fixture("scene-proposal.valid.json").to_string().as_bytes(),
            &["f0", "f1"],
        )
        .unwrap();
        let mut ready = job(JobState::Ready);
        ready.result = Some(stored.clone());
        assert_eq!(render_as(&ready, None, Version::V2)["result"], v2);
        assert_eq!(render_as(&ready, None, Version::V3)["result"], stored);
        // A stored v2 result is v2 for everyone.
        ready.result = Some(v2.clone());
        assert_eq!(render_as(&ready, None, Version::V3)["result"], v2);
        // Not ready: no result in any version.
        let mut running = job(JobState::Running);
        running.result = Some(stored);
        assert_eq!(
            render_as(&running, None, Version::V3)["result"],
            Value::Null
        );
    }

    #[test]
    fn queued_status_matches_the_schema_fields() {
        let status = render(&job(JobState::Queued), Some(3));
        let mut keys: Vec<_> = status.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "created_at",
                "error",
                "frames_total",
                "poll_after_ms",
                "previews",
                "queue_position",
                "result",
                "scan_id",
                "schema_version",
                "stage",
                "state",
                "updated_at"
            ]
        );
        assert_eq!(status["state"], "queued");
        assert_eq!(status["stage"], Value::Null);
        assert_eq!(status["queue_position"], 3);
        assert_eq!(status["poll_after_ms"], 2000);
        assert_eq!(status["created_at"], "2026-11-18T11:06:40Z");
        assert_eq!(status["scan_id"], "00000000-0000-0000-0000-000000000001");
        let previews = status["previews"].as_array().unwrap();
        assert_eq!(previews.len(), 2);
        assert_eq!(previews[1]["frame_id"], "f1");
        let url = previews[0]["url"].as_str().unwrap();
        assert!(url.starts_with("https://api.example/api/v2/scans/00000000-0000-0000-0000-000000000001/frames/f0/preview?exp="));
        assert!(url.len() <= 512);
        assert!(previews[0]["expires_at"].as_str().unwrap().ends_with('Z'));
    }

    #[test]
    fn running_and_terminal_states() {
        let running = render(&job(JobState::Running), Some(0));
        assert_eq!(running["stage"], "depth");
        assert_eq!(running["poll_after_ms"], 1500);
        assert!(running.get("queue_position").is_none());

        let mut failed = job(JobState::Failed);
        failed.failure = Some(Failure::new(FailureCode::Timeout, "slow"));
        let failed = render(&failed, None);
        assert_eq!(failed["poll_after_ms"], 0);
        assert_eq!(failed["stage"], Value::Null);
        assert_eq!(
            failed["error"],
            json!({"code": "TIMEOUT", "retryable": true, "message": "slow"})
        );

        let mut ready = job(JobState::Ready);
        ready.result = Some(json!({"kind": "scene_proposal"}));
        ready.failure = Some(Failure::new(
            FailureCode::RecognitionUnavailable,
            "earlier attempt",
        ));
        let ready = render(&ready, None);
        assert_eq!(ready["result"]["kind"], "scene_proposal");
        assert_eq!(ready["error"], Value::Null);
    }
}
