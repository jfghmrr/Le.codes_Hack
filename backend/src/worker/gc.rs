//! Retention: scans expire 7 days after upload with their previews and
//! result; originals left behind by an interrupted job, and files whose job
//! is gone, are removed as well.

use crate::{jobs::Jobs, storage::Storage};
use std::time::{Duration, SystemTime};
use tokio::{sync::watch, time::interval};

/// A directory without a job is left alone this long, so an upload still in
/// progress keeps its files.
const ORPHAN_AGE: Duration = Duration::from_secs(6 * 3600);
const BATCH: i64 = 200;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Swept {
    pub expired: usize,
    pub originals: usize,
    pub orphans: usize,
}

/// Sweeps every `every` until `shutdown` turns true.
pub async fn run(
    jobs: Jobs,
    storage: Storage,
    every: Duration,
    mut shutdown: watch::Receiver<bool>,
) {
    let mut tick = interval(every);
    loop {
        tokio::select! {
            _ = tick.tick() => match sweep(&jobs, &storage).await {
                Ok(swept) if swept != Swept::default() => tracing::info!(?swept, "retention sweep"),
                Ok(_) => {}
                Err(error) => tracing::warn!(%error, "retention sweep failed"),
            },
            _ = shutdown.changed() => return,
        }
        if *shutdown.borrow() {
            return;
        }
    }
}

pub async fn sweep(
    jobs: &Jobs,
    storage: &Storage,
) -> Result<Swept, Box<dyn std::error::Error + Send + Sync>> {
    let mut swept = Swept::default();
    loop {
        let expired = jobs.delete_expired(BATCH).await?;
        for id in &expired {
            storage.scan(*id).remove().await?;
        }
        swept.expired += expired.len();
        if (expired.len() as i64) < BATCH {
            break;
        }
    }
    for id in jobs.originals_left().await? {
        storage.scan(id).remove_originals().await?;
        jobs.mark_originals_deleted(id).await?;
        swept.originals += 1;
    }
    let cutoff = SystemTime::now() - ORPHAN_AGE;
    let old: Vec<_> = storage
        .scan_dirs()
        .await?
        .into_iter()
        .filter(|(_, modified)| *modified < cutoff)
        .map(|(id, _)| id)
        .collect();
    if !old.is_empty() {
        let alive = jobs.existing(&old).await?;
        for id in old.into_iter().filter(|id| !alive.contains(id)) {
            storage.scan(id).remove().await?;
            swept.orphans += 1;
        }
    }
    Ok(swept)
}
