//! Files of the cache folder: opened, found for a request, and written.

use std::collections::{BTreeMap, VecDeque};
use std::fs::{self, File};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use hyper::body::Bytes;

use super::fetch::Audience;
use super::totals::totals;
use super::TEMP_SUFFIX;
use crate::model::policy::cache_name::{self, Part};

/// The most of a body that is held in memory when the disk takes nothing.
pub(super) const WINDOW: usize = 4 * 1024 * 1024;

/// Where the bytes of a download are.
#[derive(Default)]
pub(super) struct Kept {
    /// The temporary file; it holds the first `on_disk` bytes of the body.
    pub(super) file: Option<Arc<File>>,
    pub(super) on_disk: u64,
    /// The disk takes nothing more: what follows goes to `window`.
    pub(super) lost: bool,
    window: VecDeque<Bytes>,
    /// Where `window` begins: past `on_disk` once bytes were let go.
    pub(super) start: u64,
    held: usize,
    /// Where each reader is.
    pub(super) readers: BTreeMap<u64, u64>,
    pub(super) joined: u64,
    pub(super) audience: Audience,
}

impl Kept {
    /// Takes `chunk` to the disk, else to the window.
    pub(super) fn put(&mut self, chunk: &Bytes) {
        if !self.lost {
            let written = self
                .file
                .as_deref()
                .is_some_and(|mut file| file.write_all(chunk).is_ok());
            if written {
                self.on_disk += chunk.len() as u64;
                self.start = self.on_disk;
                return;
            }
            self.lost = true;
        }
        self.held += chunk.len();
        self.window.push_back(chunk.clone());
    }

    /// Lets go of what every reader has passed while the window is too long;
    /// `false` when the slowest reader still needs it.
    pub(super) fn trim(&mut self) -> bool {
        let slowest = self.readers.values().min().copied().unwrap_or(u64::MAX);
        while self.held > WINDOW {
            let Some(length) = self.window.front().map(Bytes::len) else {
                break;
            };
            if self.start + length as u64 > slowest {
                return false;
            }
            self.window.pop_front();
            self.start += length as u64;
            self.held -= length;
        }
        true
    }

    /// The bytes of the window from `at`, at most up to the end of their chunk.
    pub(super) fn window_at(&self, at: u64, most: u64) -> Option<Bytes> {
        let mut offset = self.start;
        for chunk in &self.window {
            let next = offset + chunk.len() as u64;
            if (offset..next).contains(&at) {
                let from = (at - offset) as usize;
                let length = (next - at).min(most) as usize;
                return Some(chunk.slice(from..from + length));
            }
            offset = next;
        }
        None
    }
}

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
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(TEMP_SUFFIX) || left_by_an_earlier_version(&name, &entry) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// How long a `.part` file must have lain untouched before it counts as left.
const LEFT_AFTER: Duration = Duration::from_secs(10 * 60);

/// Whether `name` is a temporary file of the downloader of version 0.8.1,
/// `react-native-cache-video-<name>.part`, that nothing writes any more.
fn left_by_an_earlier_version(name: &str, entry: &fs::DirEntry) -> bool {
    let ours = cache_name::key_in(name).is_some() && name.ends_with(".part");
    ours && entry
        .metadata()
        .and_then(|about| about.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age >= LEFT_AFTER)
}
