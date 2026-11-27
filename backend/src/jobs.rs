//! Durable scan jobs in PostgreSQL (`scan_jobs`, migrations/0002). Every
//! state change is one statement, so the API, any number of worker tasks and
//! the retention sweep can run side by side.

use crate::auth::Owner;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{FromRow, PgConnection, PgExecutor, PgPool, types::Json};
use std::{collections::HashSet, time::Duration};
use time::OffsetDateTime;
use uuid::Uuid;

/// Active (queued or running) scans per owner.
const MAX_ACTIVE_PER_OWNER: i64 = 2;
/// Scans per owner in 24 hours.
const MAX_DAILY_PER_OWNER: i64 = 30;
/// Queued scans across all owners.
const MAX_QUEUED: i64 = 64;
/// Serializes admission checks across API instances (`pg_advisory_xact_lock`).
const ADMISSION_LOCK: i64 = 0x6d6c_5f73_6361_6e73;
const MESSAGE_LEN: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Running,
    Ready,
    Failed,
    Cancelled,
}

impl JobState {
    fn parse(text: &str) -> Self {
        match text {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "ready" => Self::Ready,
            "failed" => Self::Failed,
            _ => Self::Cancelled,
        }
    }

    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Ready | Self::Failed | Self::Cancelled)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Decode,
    Segmentation,
    Depth,
    Geometry,
    Registration,
    Fusion,
}

impl Stage {
    fn as_str(self) -> &'static str {
        match self {
            Self::Decode => "decode",
            Self::Segmentation => "segmentation",
            Self::Depth => "depth",
            Self::Geometry => "geometry",
            Self::Registration => "registration",
            Self::Fusion => "fusion",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        serde_json::from_value(Value::String(text.to_owned())).ok()
    }
}

/// Why a job did not produce a result (the `error.code` of a ScanStatus).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum FailureCode {
    InvalidInput,
    UnsupportedMedia,
    RecognitionUnavailable,
    Timeout,
    Internal,
    Cancelled,
}

impl FailureCode {
    fn as_str(self) -> &'static str {
        match self {
            Self::InvalidInput => "INVALID_INPUT",
            Self::UnsupportedMedia => "UNSUPPORTED_MEDIA",
            Self::RecognitionUnavailable => "RECOGNITION_UNAVAILABLE",
            Self::Timeout => "TIMEOUT",
            Self::Internal => "INTERNAL",
            Self::Cancelled => "CANCELLED",
        }
    }

    fn parse(text: &str) -> Self {
        serde_json::from_value(Value::String(text.to_owned())).unwrap_or(Self::Internal)
    }

    /// Whether submitting the same photos again may succeed.
    pub fn retryable(self) -> bool {
        matches!(self, Self::RecognitionUnavailable | Self::Timeout)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: FailureCode,
    pub message: String,
}

impl Failure {
    pub fn new(code: FailureCode, message: impl Into<String>) -> Self {
        let message: String = message.into();
        Self {
            code,
            message: message.chars().take(MESSAGE_LEN).collect(),
        }
    }
}

/// A scan job as the API reports it.
#[derive(Clone, Debug)]
pub struct Job {
    pub id: Uuid,
    pub owner_sid: String,
    pub owner_uid: Option<String>,
    pub payload_digest: String,
    pub capture: Value,
    pub frames_total: i16,
    pub state: JobState,
    pub stage: Option<Stage>,
    pub result: Option<Value>,
    pub failure: Option<Failure>,
    pub created_at: OffsetDateTime,
    pub updated_at: OffsetDateTime,
}

const JOB_COLUMNS: &str = "id, owner_sid, owner_uid, payload_digest, capture, frames_total, state, \
     stage, result, error_code, error_message, created_at, updated_at";

#[derive(FromRow)]
struct JobRow {
    id: Uuid,
    owner_sid: String,
    owner_uid: Option<String>,
    payload_digest: String,
    capture: Json<Value>,
    frames_total: i16,
    state: String,
    stage: Option<String>,
    result: Option<Json<Value>>,
    error_code: Option<String>,
    error_message: Option<String>,
    created_at: OffsetDateTime,
    updated_at: OffsetDateTime,
}

impl From<JobRow> for Job {
    fn from(row: JobRow) -> Self {
        Self {
            id: row.id,
            owner_sid: row.owner_sid,
            owner_uid: row.owner_uid,
            payload_digest: row.payload_digest,
            capture: row.capture.0,
            frames_total: row.frames_total,
            state: JobState::parse(&row.state),
            stage: row.stage.as_deref().and_then(Stage::parse),
            result: row.result.map(|result| result.0),
            failure: row.error_code.map(|code| Failure {
                code: FailureCode::parse(&code),
                message: row.error_message.unwrap_or_default(),
            }),
            created_at: row.created_at,
            updated_at: row.updated_at,
        }
    }
}

/// A job to admit.
pub struct NewJob<'a> {
    pub id: Uuid,
    pub owner: &'a Owner,
    pub request_id: Uuid,
    pub payload_digest: &'a str,
    pub capture: Value,
    pub frames_total: i16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Quota {
    /// The owner already has the most scans in progress.
    Active,
    /// The owner reached the daily number of scans.
    Daily,
    /// The shared queue is full.
    Queue,
}

pub enum Admission {
    Created(Job),
    /// The owner already used this `request_id`.
    Existing(Job),
    Refused(Quota),
}

/// A job a worker task now holds a lease on.
pub struct Claimed {
    pub id: Uuid,
    pub capture: Value,
    pub attempts: i16,
    pub cancel_requested: bool,
}

/// How a worker task ends its hold on a job.
pub enum Outcome {
    Ready(Value),
    Failed(Failure),
    /// Back to the queue after `after`; counts as an attempt.
    Retry {
        after: Duration,
        failure: Failure,
    },
    /// Back to the queue at once; the attempt does not count (shutdown).
    Release,
}

#[derive(Clone)]
pub struct Jobs {
    pool: PgPool,
}

async fn find_by_request<'e>(
    executor: impl PgExecutor<'e>,
    sid: &str,
    request_id: Uuid,
) -> sqlx::Result<Option<Job>> {
    let sql =
        format!("SELECT {JOB_COLUMNS} FROM scan_jobs WHERE owner_sid = $1 AND request_id = $2");
    let row: Option<JobRow> = sqlx::query_as(&sql)
        .bind(sid)
        .bind(request_id)
        .fetch_optional(executor)
        .await?;
    Ok(row.map(Job::from))
}

async fn refused(conn: &mut PgConnection, owner: &Owner) -> sqlx::Result<Option<Quota>> {
    // Active jobs come from scan_jobs; the daily count from the upload log, which deletions do not touch.
    let (active, daily): (i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM scan_jobs
                 WHERE state IN ('queued', 'running')
                   AND (owner_uid = $2 OR (owner_uid IS NULL AND owner_sid = $1))),
                (SELECT count(*) FROM scan_uploads
                 WHERE created_at > now() - interval '24 hours'
                   AND (owner_uid = $2 OR (owner_uid IS NULL AND owner_sid = $1)))",
    )
    .bind(&owner.sid)
    .bind(&owner.uid)
    .fetch_one(&mut *conn)
    .await?;
    if active >= MAX_ACTIVE_PER_OWNER {
        return Ok(Some(Quota::Active));
    }
    if daily >= MAX_DAILY_PER_OWNER {
        return Ok(Some(Quota::Daily));
    }
    let (queued,): (i64,) = sqlx::query_as("SELECT count(*) FROM scan_jobs WHERE state = 'queued'")
        .fetch_one(&mut *conn)
        .await?;
    Ok((queued >= MAX_QUEUED).then_some(Quota::Queue))
}

impl Jobs {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn ping(&self) -> sqlx::Result<()> {
        sqlx::query("SELECT 1").execute(&self.pool).await.map(drop)
    }

    pub async fn get(&self, id: Uuid) -> sqlx::Result<Option<Job>> {
        let sql = format!("SELECT {JOB_COLUMNS} FROM scan_jobs WHERE id = $1");
        let row: Option<JobRow> = sqlx::query_as(&sql)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?;
        Ok(row.map(Job::from))
    }

    pub async fn by_request(&self, sid: &str, request_id: Uuid) -> sqlx::Result<Option<Job>> {
        find_by_request(&self.pool, sid, request_id).await
    }

    /// Queued jobs that will be claimed before this one.
    pub async fn queue_position(&self, job: &Job) -> sqlx::Result<i64> {
        let (ahead,): (i64,) = sqlx::query_as(
            "SELECT count(*) FROM scan_jobs
             WHERE state = 'queued' AND (created_at, id) < ($1, $2)",
        )
        .bind(job.created_at)
        .bind(job.id)
        .fetch_one(&self.pool)
        .await?;
        Ok(ahead)
    }

    /// A cheap check before an upload is read; [`Jobs::admit`] repeats it.
    pub async fn refusal(&self, owner: &Owner) -> sqlx::Result<Option<Quota>> {
        refused(&mut *self.pool.acquire().await?, owner).await
    }

    /// Inserts the job unless the owner already used its `request_id` or a
    /// quota is exhausted. Admissions are serialized, so the quotas hold
    /// under concurrent uploads.
    pub async fn admit(&self, new: NewJob<'_>) -> sqlx::Result<Admission> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(ADMISSION_LOCK)
            .execute(&mut *tx)
            .await?;
        if let Some(existing) = find_by_request(&mut *tx, &new.owner.sid, new.request_id).await? {
            return Ok(Admission::Existing(existing));
        }
        let quota = refused(&mut tx, new.owner).await?;
        if let Some(quota) = quota {
            return Ok(Admission::Refused(quota));
        }
        let sql = format!(
            "INSERT INTO scan_jobs (id, owner_sid, owner_uid, request_id, payload_digest, capture, frames_total)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING {JOB_COLUMNS}"
        );
        let row: JobRow = sqlx::query_as(&sql)
            .bind(new.id)
            .bind(&new.owner.sid)
            .bind(&new.owner.uid)
            .bind(new.request_id)
            .bind(new.payload_digest)
            .bind(Json(&new.capture))
            .bind(new.frames_total)
            .fetch_one(&mut *tx)
            .await?;
        sqlx::query("INSERT INTO scan_uploads (owner_sid, owner_uid) VALUES ($1, $2)")
            .bind(&new.owner.sid)
            .bind(&new.owner.uid)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Admission::Created(row.into()))
    }

    /// Cancels a queued job at once and marks a running one; the state
    /// after the change, or `None` when the job had already ended.
    pub async fn cancel(&self, id: Uuid) -> sqlx::Result<Option<JobState>> {
        let state: Option<(String,)> = sqlx::query_as(
            "UPDATE scan_jobs SET
                 cancel_requested = true,
                 state = CASE WHEN state = 'queued' THEN 'cancelled' ELSE state END,
                 error_code = CASE WHEN state = 'queued' THEN 'CANCELLED' ELSE error_code END,
                 error_message = CASE WHEN state = 'queued' THEN 'cancelled by the owner' ELSE error_message END,
                 finished_at = CASE WHEN state = 'queued' THEN now() ELSE finished_at END,
                 updated_at = CASE WHEN state = 'queued' THEN now() ELSE updated_at END
             WHERE id = $1 AND state IN ('queued', 'running')
             RETURNING state",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(state.map(|(state,)| JobState::parse(&state)))
    }

    pub async fn delete(&self, id: Uuid) -> sqlx::Result<bool> {
        let done = sqlx::query("DELETE FROM scan_jobs WHERE id = $1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(done.rows_affected() > 0)
    }

    /// After sign-in: the session's guest scans move to the account.
    pub async fn claim_guest_scans(&self, owner: &Owner) -> sqlx::Result<u64> {
        let Some(uid) = &owner.uid else {
            return Ok(0);
        };
        let done = sqlx::query(
            "UPDATE scan_jobs SET owner_uid = $2 WHERE owner_sid = $1 AND owner_uid IS NULL",
        )
        .bind(&owner.sid)
        .bind(uid)
        .execute(&self.pool)
        .await?;
        // Guest uploads keep counting against the account, so signing in does not reset the quota.
        sqlx::query(
            "UPDATE scan_uploads SET owner_uid = $2 WHERE owner_sid = $1 AND owner_uid IS NULL",
        )
        .bind(&owner.sid)
        .bind(uid)
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected())
    }

    /// Takes the oldest queued job that may run now, or a running job whose
    /// worker stopped renewing its lease.
    pub async fn claim_next(&self, worker: &str, lease: Duration) -> sqlx::Result<Option<Claimed>> {
        let row: Option<(Uuid, Json<Value>, i16, bool)> = sqlx::query_as(
            "UPDATE scan_jobs AS job SET
                 state = 'running',
                 attempts = job.attempts + 1,
                 worker_id = $1,
                 lease_until = now() + make_interval(secs => $2),
                 stage = NULL,
                 started_at = COALESCE(job.started_at, now()),
                 updated_at = now()
             WHERE job.id = (
                 SELECT id FROM scan_jobs
                 WHERE (state = 'queued' AND not_before <= now())
                    OR (state = 'running' AND lease_until < now())
                 ORDER BY created_at, id
                 LIMIT 1
                 FOR UPDATE SKIP LOCKED
             )
             RETURNING job.id, job.capture, job.attempts, job.cancel_requested",
        )
        .bind(worker)
        .bind(lease.as_secs_f64())
        .fetch_optional(&self.pool)
        .await?;
        Ok(
            row.map(|(id, capture, attempts, cancel_requested)| Claimed {
                id,
                capture: capture.0,
                attempts,
                cancel_requested,
            }),
        )
    }

    /// Renews the lease. `None` when the job is no longer this worker's
    /// (deleted, or reclaimed after the lease ran out); otherwise whether
    /// cancellation was requested.
    pub async fn heartbeat(
        &self,
        id: Uuid,
        worker: &str,
        lease: Duration,
    ) -> sqlx::Result<Option<bool>> {
        let row: Option<(bool,)> = sqlx::query_as(
            "UPDATE scan_jobs SET lease_until = now() + make_interval(secs => $3)
             WHERE id = $1 AND worker_id = $2 AND state = 'running'
             RETURNING cancel_requested",
        )
        .bind(id)
        .bind(worker)
        .bind(lease.as_secs_f64())
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|(cancel_requested,)| cancel_requested))
    }

    pub async fn set_stage(
        &self,
        id: Uuid,
        worker: &str,
        stage: Option<Stage>,
    ) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE scan_jobs SET stage = $3, updated_at = now()
             WHERE id = $1 AND worker_id = $2 AND state = 'running' AND stage IS DISTINCT FROM $3",
        )
        .bind(id)
        .bind(worker)
        .bind(stage.map(Stage::as_str))
        .execute(&self.pool)
        .await
        .map(drop)
    }

    /// Ends this worker's hold on the job. A cancellation requested in the
    /// meantime wins over any outcome. Returns the new state, or `None` when
    /// the job is no longer this worker's.
    pub async fn finish(
        &self,
        id: Uuid,
        worker: &str,
        outcome: Outcome,
    ) -> sqlx::Result<Option<JobState>> {
        let (state, result, failure, delay, refund) = match outcome {
            Outcome::Ready(result) => ("ready", Some(result), None, Duration::ZERO, 0_i16),
            Outcome::Failed(failure) => ("failed", None, Some(failure), Duration::ZERO, 0),
            Outcome::Retry { after, failure } => ("queued", None, Some(failure), after, 0),
            Outcome::Release => ("queued", None, None, Duration::ZERO, 1),
        };
        let row: Option<(String,)> = sqlx::query_as(
            "UPDATE scan_jobs SET
                 state = CASE WHEN cancel_requested THEN 'cancelled' ELSE $3 END,
                 result = CASE WHEN cancel_requested THEN NULL ELSE $4 END,
                 error_code = CASE WHEN cancel_requested THEN 'CANCELLED' ELSE $5 END,
                 error_message = CASE WHEN cancel_requested THEN 'cancelled by the owner' ELSE $6 END,
                 finished_at = CASE WHEN cancel_requested OR $3 <> 'queued' THEN now() END,
                 not_before = now() + make_interval(secs => $7),
                 attempts = greatest(attempts - $8, 0),
                 worker_id = NULL,
                 lease_until = NULL,
                 stage = NULL,
                 updated_at = now()
             WHERE id = $1 AND worker_id = $2 AND state = 'running'
             RETURNING state",
        )
        .bind(id)
        .bind(worker)
        .bind(state)
        .bind(result.map(Json))
        .bind(failure.as_ref().map(|f| f.code.as_str()))
        .bind(failure.as_ref().map(|f| f.message.as_str()))
        .bind(delay.as_secs_f64())
        .bind(refund)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|(state,)| JobState::parse(&state)))
    }

    pub async fn mark_originals_deleted(&self, id: Uuid) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE scan_jobs SET originals_deleted_at = now()
             WHERE id = $1 AND originals_deleted_at IS NULL",
        )
        .bind(id)
        .execute(&self.pool)
        .await
        .map(drop)
    }

    /// Ended jobs whose originals are still on disk, such as after a crash
    /// between the end of a job and the removal of its frames.
    pub async fn originals_left(&self) -> sqlx::Result<Vec<Uuid>> {
        let rows: Vec<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM scan_jobs
             WHERE finished_at IS NOT NULL AND originals_deleted_at IS NULL
               AND finished_at < now() - interval '1 minute'
             LIMIT 500",
        )
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(id,)| id).collect())
    }

    /// Deletes up to `limit` expired jobs and returns their ids; also prunes the upload log.
    pub async fn delete_expired(&self, limit: i64) -> sqlx::Result<Vec<Uuid>> {
        sqlx::query("DELETE FROM scan_uploads WHERE created_at < now() - interval '2 days'")
            .execute(&self.pool)
            .await?;
        let rows: Vec<(Uuid,)> = sqlx::query_as(
            "DELETE FROM scan_jobs WHERE id IN (
                 SELECT id FROM scan_jobs WHERE expires_at < now() ORDER BY expires_at LIMIT $1
             )
             RETURNING id",
        )
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(|(id,)| id).collect())
    }

    /// Which of `ids` still have a job.
    pub async fn existing(&self, ids: &[Uuid]) -> sqlx::Result<HashSet<Uuid>> {
        let rows: Vec<(Uuid,)> = sqlx::query_as("SELECT id FROM scan_jobs WHERE id = ANY($1)")
            .bind(ids)
            .fetch_all(&self.pool)
            .await?;
        Ok(rows.into_iter().map(|(id,)| id).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vocabularies_match_the_migration() {
        for stage in [
            Stage::Decode,
            Stage::Segmentation,
            Stage::Depth,
            Stage::Geometry,
            Stage::Registration,
            Stage::Fusion,
        ] {
            assert_eq!(Stage::parse(stage.as_str()), Some(stage));
        }
        assert_eq!(Stage::parse("warmup"), None);
        for code in [
            FailureCode::InvalidInput,
            FailureCode::UnsupportedMedia,
            FailureCode::RecognitionUnavailable,
            FailureCode::Timeout,
            FailureCode::Internal,
            FailureCode::Cancelled,
        ] {
            assert_eq!(FailureCode::parse(code.as_str()), code);
        }
        assert!(FailureCode::Timeout.retryable());
        assert!(!FailureCode::InvalidInput.retryable());
    }

    #[test]
    fn failure_messages_fit_the_column() {
        let failure = Failure::new(FailureCode::Internal, "ж".repeat(300));
        assert_eq!(failure.message.chars().count(), MESSAGE_LEN);
    }
}
