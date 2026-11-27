//! Private scan files under `MOVELOGIC_DATA_DIR/scans/<scan_id>/`:
//! `frames/<frame_id>.<ext>` holds the exact uploaded bytes until the job
//! ends, `previews/<frame_id>.jpg` stays until the scan expires. Directories
//! are 0700, files 0600, and a file appears only once it is complete
//! (written to a temporary name, synced, renamed).

use std::{
    io,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tokio::{fs, io::AsyncWriteExt};
use uuid::Uuid;

#[derive(Clone)]
pub struct Storage {
    scans: PathBuf,
}

/// The files of one scan.
#[derive(Clone)]
pub struct ScanFiles {
    dir: PathBuf,
}

fn private_dirs() -> fs::DirBuilder {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder
}

fn private_file() -> fs::OpenOptions {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    options
}

fn temporary_name(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    target.with_file_name(format!(".{name}.{}.part", Uuid::new_v4().simple()))
}

async fn remove_dir(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

impl Storage {
    /// Creates `<data_dir>/scans` when missing.
    pub async fn open(data_dir: &Path) -> io::Result<Self> {
        let scans = data_dir.join("scans");
        private_dirs().create(&scans).await?;
        Ok(Self { scans })
    }

    pub fn scan(&self, id: Uuid) -> ScanFiles {
        ScanFiles {
            dir: self.scans.join(id.to_string()),
        }
    }

    /// Proves the volume accepts writes by creating and removing a file.
    pub async fn check_writable(&self) -> io::Result<()> {
        let probe = self
            .scans
            .join(format!(".ready-{}", Uuid::new_v4().simple()));
        let mut file = private_file().open(&probe).await?;
        let written = file.write_all(b"ok").await;
        drop(file);
        fs::remove_file(&probe).await?;
        written
    }

    /// Scan directories on disk with their modification times, for the
    /// sweep of files whose job no longer exists.
    pub async fn scan_dirs(&self) -> io::Result<Vec<(Uuid, SystemTime)>> {
        let mut found = Vec::new();
        let mut entries = fs::read_dir(&self.scans).await?;
        while let Some(entry) = entries.next_entry().await? {
            let Some(id) = entry
                .file_name()
                .to_str()
                .and_then(|name| Uuid::parse_str(name).ok())
            else {
                continue;
            };
            let metadata = match entry.metadata().await {
                // Removed while listing.
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                metadata => metadata?,
            };
            if metadata.is_dir() {
                found.push((id, metadata.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
            }
        }
        Ok(found)
    }
}

impl ScanFiles {
    pub async fn create(&self) -> io::Result<()> {
        private_dirs().create(self.dir.join("frames")).await?;
        private_dirs().create(self.dir.join("previews")).await
    }

    pub fn original(&self, frame_id: &str, extension: &str) -> PathBuf {
        self.dir
            .join("frames")
            .join(format!("{frame_id}.{extension}"))
    }

    pub fn preview(&self, frame_id: &str) -> PathBuf {
        self.dir.join("previews").join(format!("{frame_id}.jpg"))
    }

    /// The stored original of `frame_id`, whatever its extension.
    pub async fn find_original(&self, frame_id: &str) -> io::Result<Option<PathBuf>> {
        let mut entries = match fs::read_dir(self.dir.join("frames")).await {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            entries => entries?,
        };
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.file_stem().and_then(|stem| stem.to_str()) == Some(frame_id)
                && path.extension().is_some()
            {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }

    /// Starts writing a file that becomes visible at `commit`.
    pub async fn incoming(&self, near: &Path) -> io::Result<Incoming> {
        let temporary = temporary_name(near);
        let file = private_file().open(&temporary).await?;
        Ok(Incoming {
            file,
            temporary,
            done: false,
        })
    }

    /// Writes a whole file atomically.
    pub async fn write(&self, target: &Path, bytes: &[u8]) -> io::Result<()> {
        let mut incoming = self.incoming(target).await?;
        incoming.write(bytes).await?;
        incoming.commit(target).await
    }

    pub async fn remove_originals(&self) -> io::Result<()> {
        remove_dir(&self.dir.join("frames")).await
    }

    pub async fn remove(&self) -> io::Result<()> {
        remove_dir(&self.dir).await
    }

    /// Removes the scan's files when dropped, unless [`Cleanup::keep`] was
    /// called: an upload that fails or is abandoned leaves nothing behind.
    pub fn cleanup_guard(&self) -> Cleanup {
        Cleanup {
            dir: Some(self.dir.clone()),
        }
    }
}

/// A file being written under a temporary name; dropped unfinished, it is
/// removed.
pub struct Incoming {
    file: fs::File,
    temporary: PathBuf,
    done: bool,
}

impl Incoming {
    pub async fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.write_all(bytes).await
    }

    pub async fn commit(mut self, target: &Path) -> io::Result<()> {
        self.file.flush().await?;
        self.file.sync_all().await?;
        fs::rename(&self.temporary, target).await?;
        self.done = true;
        Ok(())
    }
}

impl Drop for Incoming {
    fn drop(&mut self) {
        if !self.done {
            let _ = std::fs::remove_file(&self.temporary);
        }
    }
}

pub struct Cleanup {
    dir: Option<PathBuf>,
}

impl Cleanup {
    pub fn keep(mut self) {
        self.dir = None;
    }
}

impl Drop for Cleanup {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.take() {
            let remove = move || match std::fs::remove_dir_all(&dir) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    tracing::warn!(%error, "could not remove files of an abandoned upload");
                }
                _ => {}
            };
            match tokio::runtime::Handle::try_current() {
                Ok(runtime) => {
                    runtime.spawn_blocking(remove);
                }
                Err(_) => remove(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn files_are_private_and_atomic() {
        let root = tempfile::tempdir().unwrap();
        let storage = Storage::open(root.path()).await.unwrap();
        storage.check_writable().await.unwrap();
        let id = Uuid::new_v4();
        let scan = storage.scan(id);
        scan.create().await.unwrap();
        let target = scan.original("f0", "jpg");
        let mut incoming = scan.incoming(&target).await.unwrap();
        incoming.write(b"abc").await.unwrap();
        assert!(!target.exists(), "visible before commit");
        incoming.commit(&target).await.unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"abc");
        assert_eq!(
            scan.find_original("f0").await.unwrap(),
            Some(target.clone())
        );
        assert_eq!(scan.find_original("f1").await.unwrap(), None);
        #[cfg(unix)]
        {
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&target), 0o600);
            assert_eq!(mode(target.parent().unwrap()), 0o700);
            assert_eq!(mode(&root.path().join("scans").join(id.to_string())), 0o700);
        }
        let dirs = storage.scan_dirs().await.unwrap();
        assert_eq!(dirs.iter().map(|(id, _)| *id).collect::<Vec<_>>(), [id]);
        scan.write(&scan.preview("f0"), b"jpeg").await.unwrap();
        scan.remove_originals().await.unwrap();
        assert!(!target.exists());
        assert!(scan.preview("f0").exists());
        scan.remove().await.unwrap();
        scan.remove().await.unwrap();
        assert!(storage.scan_dirs().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn abandoned_writes_leave_nothing() {
        let root = tempfile::tempdir().unwrap();
        let storage = Storage::open(root.path()).await.unwrap();
        let scan = storage.scan(Uuid::new_v4());
        scan.create().await.unwrap();
        let target = scan.original("f0", "png");
        let mut incoming = scan.incoming(&target).await.unwrap();
        incoming.write(b"partial").await.unwrap();
        drop(incoming);
        let frames = root.path().join("scans").read_dir().unwrap().count();
        assert_eq!(frames, 1);
        assert_eq!(
            std::fs::read_dir(target.parent().unwrap()).unwrap().count(),
            0
        );
        let guard = scan.cleanup_guard();
        drop(guard);
        for _ in 0..100 {
            if storage.scan_dirs().await.unwrap().is_empty() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("cleanup guard left the scan directory");
    }
}
