//! Files of the cache folder: opened, found for a request, and written.

use std::fs::{self, File};
use std::io::{self, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use super::totals::totals;
use super::TEMP_SUFFIX;
use crate::model::policy::cache_name::Part;

/// The name a file of the cache folder is reported by.
pub(crate) fn name_of(file: &Path) -> Option<&str> {
    file.file_name()?.to_str()
}

/// What of a file on disk answers a request.
pub(crate) struct Found {
    /// The open file, at the first byte to send.
    pub handle: File,
    /// The file it was opened from.
    pub file: PathBuf,
    /// The length of that file, which is all that is sent when `span` is none.
    pub bytes: u64,
    /// For a part: the length of the whole resource, when known.
    pub total: Option<u64>,
    /// The first and last byte to send and the length they are part of, for a
    /// partial answer.
    pub span: Option<(u64, u64, u64)>,
}

/// What a request wants of one file: all of it, or the part a range names.
pub(crate) struct Wanted {
    pub whole: PathBuf,
    pub part: Option<Part>,
}

impl Wanted {
    /// The file a download of this becomes.
    pub fn file(&self) -> &Path {
        self.part.as_ref().map_or(&self.whole, |part| &part.file)
    }

    /// The answer from disk. A part comes from the file that keeps it, else
    /// it is cut from the whole file.
    pub fn on_disk(&self) -> Option<Found> {
        let found = |handle, file: &Path, bytes, total, span| Found {
            handle,
            file: file.to_path_buf(),
            bytes,
            total,
            span,
        };
        let Some(part) = &self.part else {
            return open(&self.whole)
                .map(|(file, length)| found(file, &self.whole, length, None, None));
        };
        let kept = open(&part.file);
        let total = totals().get(&part.file).copied();
        if let (Some((_, length)), Some(total)) = (&kept, total) {
            // A file longer than the range is not that part.
            if *length > 0 && *length - 1 <= part.to - part.from {
                let (file, length) = kept?;
                let span = (part.from, part.from + length - 1, total);
                return Some(found(file, &part.file, length, Some(total), Some(span)));
            }
        }
        if let Some((mut file, size)) = open(&self.whole) {
            if part.from < size && file.seek(SeekFrom::Start(part.from)).is_ok() {
                let span = (part.from, part.to.min(size - 1), size);
                return Some(found(file, &self.whole, size, None, Some(span)));
            }
        }
        // As the JavaScript proxy answers a part without a total.
        kept.map(|(file, length)| found(file, &part.file, length, None, None))
    }
}

/// A file that can be served, and its length.
pub(crate) fn open(path: &Path) -> Option<(File, u64)> {
    let file = File::open(path).ok()?;
    let about = file.metadata().ok().filter(|about| about.is_file())?;
    Some((file, about.len()))
}

/// A name of its own for each write, beside the file it will become.
pub(super) fn temp_path(file: &Path) -> PathBuf {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(
        ".{}{TEMP_SUFFIX}",
        WRITES.fetch_add(1, Ordering::Relaxed)
    ));
    PathBuf::from(name)
}

/// Writes a whole file in one step: readers see the old one or the new one.
pub(crate) fn store(file: &Path, body: &[u8]) -> bool {
    let temp = temp_path(file);
    let written: io::Result<()> = fs::write(&temp, body).and_then(|()| fs::rename(&temp, file));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written.is_ok()
}

/// Makes the cache folder and removes what a stopped download left in it.
pub(crate) fn prepare(folder: &Path) {
    // A folder that cannot be made only means nothing is kept.
    let _ = fs::create_dir_all(folder);
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().ends_with(TEMP_SUFFIX) {
            let _ = fs::remove_file(entry.path());
        }
    }
}
