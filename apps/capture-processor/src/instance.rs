//! Single-instance guard.
//!
//! The processor is intentionally sequential. A second process pointed at the
//! same artifact directory must not poll and publish concurrently, so startup
//! takes an exclusive lock next to the artifacts and fails fast otherwise.

use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::Path;

use fs2::FileExt;

pub struct InstanceLock {
    file: File,
}

impl InstanceLock {
    /// Acquire the exclusive lock for an artifact directory.
    pub fn acquire(directory: &Path) -> io::Result<Self> {
        let path = directory.join(".processor.lock");
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)?;
        file.try_lock_exclusive()?;
        file.set_len(0)?;
        file.seek(SeekFrom::Start(0))?;
        writeln!(file, "pid {}", std::process::id())?;
        file.sync_all()?;
        Ok(Self { file })
    }
}

impl Drop for InstanceLock {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_instance_cannot_lock_the_same_directory() {
        let directory = tempfile::tempdir().unwrap();
        let first = InstanceLock::acquire(directory.path()).unwrap();
        assert!(InstanceLock::acquire(directory.path()).is_err());
        drop(first);
        assert!(InstanceLock::acquire(directory.path()).is_ok());
    }
}
