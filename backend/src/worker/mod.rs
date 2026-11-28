//! The job runner: claims a scan job, sends its originals to the CV worker,
//! keeps the lease alive and the stage current while waiting, validates the
//! answer and ends the job. Only transient failures are retried, with
//! backoff, for at most [`MAX_ATTEMPTS`] attempts.

mod gc;
pub mod vision;

use crate::{
    config::WorkerConfig,
    jobs::{Claimed, Failure, FailureCode, Jobs, Outcome},
    schema::{capture::ScanCapture, proposal},
    storage::Storage,
};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{Notify, watch},
    task::JoinHandle,
    time::{MissedTickBehavior, interval, sleep},
};
use uuid::Uuid;
use vision::{FramePart, Health, Reply, Vision};

pub const MAX_ATTEMPTS: i16 = 3;

pub struct Runner {
    jobs: Jobs,
    storage: Storage,
    vision: Vision,
    config: WorkerConfig,
    progress_interval: Duration,
}

impl Runner {
    pub fn new(
        jobs: Jobs,
        storage: Storage,
        vision: Vision,
        config: WorkerConfig,
        progress_interval: Duration,
    ) -> Self {
        Self {
            jobs,
            storage,
            vision,
            config,
            progress_interval,
        }
    }

    /// Starts `concurrency` worker tasks. They stop claiming when `shutdown`
    /// turns true and hand a job in progress back to the queue.
    pub fn spawn(
        self: &Arc<Self>,
        wake: Arc<Notify>,
        shutdown: watch::Receiver<bool>,
    ) -> Vec<JoinHandle<()>> {
        (0..self.config.concurrency)
            .map(|_| {
                let runner = Arc::clone(self);
                let wake = Arc::clone(&wake);
                let shutdown = shutdown.clone();
                tokio::spawn(async move { runner.work(wake, shutdown).await })
            })
            .collect()
    }

    /// Starts the retention sweep: at start and then every `gc_interval`.
    pub fn spawn_sweep(&self, shutdown: watch::Receiver<bool>) -> JoinHandle<()> {
        tokio::spawn(gc::run(
            self.jobs.clone(),
            self.storage.clone(),
            self.config.gc_interval,
            shutdown,
        ))
    }

    async fn work(&self, wake: Arc<Notify>, mut shutdown: watch::Receiver<bool>) {
        let worker = format!("worker-{}", Uuid::new_v4().simple());
        // A dropped sender counts as a shutdown too.
        while !*shutdown.borrow() && shutdown.has_changed().is_ok() {
            match self.jobs.claim_next(&worker, self.config.lease).await {
                Ok(Some(job)) => self.run(job, &worker, &mut shutdown).await,
                Ok(None) => {
                    tokio::select! {
                        () = wake.notified() => {}
                        () = sleep(self.config.idle_poll) => {}
                        _ = shutdown.changed() => {}
                    }
                }
                Err(error) => {
                    tracing::warn!(%error, "could not claim a scan job");
                    tokio::select! {
                        () = sleep(self.config.idle_poll * 5) => {}
                        _ = shutdown.changed() => {}
                    }
                }
            }
        }
    }

    async fn run(&self, job: Claimed, worker: &str, shutdown: &mut watch::Receiver<bool>) {
        let id = job.id;
        let Some(outcome) = self.attempt(&job, worker, shutdown).await else {
            tracing::warn!(job = %id, "scan job lease lost; another worker may hold it");
            return;
        };
        match self.jobs.finish(id, worker, outcome).await {
            Ok(Some(state)) if state.is_terminal() => {
                tracing::info!(job = %id, ?state, "scan job ended");
                self.remove_originals(id).await;
            }
            Ok(Some(state)) => tracing::debug!(job = %id, ?state, "scan job queued again"),
            Ok(None) => tracing::warn!(job = %id, "scan job changed hands before it ended"),
            Err(error) => {
                tracing::error!(job = %id, %error, "could not record the end of a scan job");
            }
        }
    }

    /// One attempt; `None` when the job stopped being this worker's.
    async fn attempt(
        &self,
        job: &Claimed,
        worker: &str,
        shutdown: &mut watch::Receiver<bool>,
    ) -> Option<Outcome> {
        if job.cancel_requested {
            // Cancellation wins inside `finish`, whatever the outcome says.
            return Some(Outcome::Failed(Failure::new(
                FailureCode::Cancelled,
                "cancelled",
            )));
        }
        if job.attempts > MAX_ATTEMPTS {
            return Some(Outcome::Failed(Failure::new(
                FailureCode::Timeout,
                "the scan was interrupted too many times",
            )));
        }
        if self.vision.health().await == Health::Loading {
            // Models load once after start; waiting costs no attempt.
            sleep(self.config.idle_poll).await;
            return Some(Outcome::Release);
        }
        tracing::info!(job = %job.id, attempt = job.attempts, "scan job started");
        let Some(capture) = ScanCapture::from_stored(&job.capture) else {
            return Some(Outcome::Failed(Failure::new(
                FailureCode::Internal,
                "stored capture is unreadable",
            )));
        };
        let frame_ids = capture.frame_ids_by_order();
        let frames = match self.load_frames(job.id, &frame_ids).await {
            Ok(frames) => frames,
            Err(failure) => return Some(Outcome::Failed(failure)),
        };
        let reply = tokio::select! {
            reply = self.vision.reconstruct(job.id, &job.capture, frames) => reply,
            () = self.keep_alive(job.id, worker) => return None,
            _ = shutdown.changed() => return Some(Outcome::Release),
        };
        Some(self.judge(job, reply, &frame_ids))
    }

    fn judge(&self, job: &Claimed, reply: Reply, frame_ids: &[&str]) -> Outcome {
        match reply {
            Reply::Proposal(body) => {
                match proposal::validate_answer(&body, frame_ids, self.vision.proposal_version()) {
                    Ok(result) => Outcome::Ready(result),
                    Err(error) => {
                        tracing::error!(job = %job.id, %error, "the CV worker returned an invalid proposal");
                        Outcome::Failed(Failure::new(
                            FailureCode::Internal,
                            format!("invalid proposal: {error}"),
                        ))
                    }
                }
            }
            Reply::Refused(failure) => {
                tracing::warn!(job = %job.id, code = ?failure.code, message = %failure.message, "the CV worker refused a scan");
                Outcome::Failed(failure)
            }
            Reply::Transient(failure) if job.attempts < MAX_ATTEMPTS => {
                let after = self.config.retry_backoff * 2_u32.pow(job.attempts.max(1) as u32 - 1);
                tracing::warn!(job = %job.id, code = ?failure.code, message = %failure.message, retry_in = ?after, "scan attempt failed");
                Outcome::Retry { after, failure }
            }
            Reply::Transient(failure) => {
                tracing::warn!(job = %job.id, code = ?failure.code, message = %failure.message, "last scan attempt failed");
                Outcome::Failed(failure)
            }
        }
    }

    /// The originals in the order the CV worker expects them.
    async fn load_frames(&self, id: Uuid, frame_ids: &[&str]) -> Result<Vec<FramePart>, Failure> {
        let files = self.storage.scan(id);
        let missing = || Failure::new(FailureCode::Internal, "an original frame is missing");
        let mut frames = Vec::with_capacity(frame_ids.len());
        for frame_id in frame_ids {
            let path = files
                .find_original(frame_id)
                .await
                .map_err(|_| missing())?
                .ok_or_else(missing)?;
            let bytes = tokio::fs::read(&path).await.map_err(|_| missing())?;
            frames.push(FramePart {
                frame_id: (*frame_id).to_owned(),
                bytes,
            });
        }
        Ok(frames)
    }

    /// Renews the lease and mirrors the worker's stage until the job stops
    /// being ours, which is the only way this returns.
    async fn keep_alive(&self, id: Uuid, worker: &str) {
        let mut heartbeat = interval(self.config.heartbeat);
        heartbeat.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut progress = interval(self.progress_interval);
        progress.set_missed_tick_behavior(MissedTickBehavior::Delay);
        let mut shown = None;
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    match self.jobs.heartbeat(id, worker, self.config.lease).await {
                        Ok(Some(_)) => {}
                        Ok(None) => return,
                        Err(error) => tracing::warn!(job = %id, %error, "lease renewal failed"),
                    }
                }
                _ = progress.tick() => {
                    if let Some(Some(stage)) = self.vision.progress(id).await
                        && shown != Some(stage)
                        && self.jobs.set_stage(id, worker, Some(stage)).await.is_ok()
                    {
                        shown = Some(stage);
                    }
                }
            }
        }
    }

    async fn remove_originals(&self, id: Uuid) {
        match self.storage.scan(id).remove_originals().await {
            Ok(()) => {
                if let Err(error) = self.jobs.mark_originals_deleted(id).await {
                    tracing::warn!(job = %id, %error, "could not record removed originals");
                }
            }
            Err(error) => tracing::warn!(job = %id, %error, "could not remove originals"),
        }
    }
}
