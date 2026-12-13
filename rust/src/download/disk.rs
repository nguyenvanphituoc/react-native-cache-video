//! Files of the cache folder: opened, served in whole or in part, and written.

use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::task::{Context, Poll};

use http_body_util::BodyExt;
use hyper::body::{Body as HttpBody, Bytes, Frame, SizeHint};
use hyper::header::{HeaderValue, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use hyper::{Response, StatusCode};
use tokio::sync::mpsc;

use super::totals::totals;
use super::{READ_CHUNK, TEMP_SUFFIX};
use crate::cache_name::Part;
use crate::index::Hold;
use crate::server::{self, Body};

/// The name a file of the cache folder is reported by.
pub(crate) fn name_of(file: &Path) -> Option<&str> {
    file.file_name()?.to_str()
}

/// An answer read from disk, and the file it was read from.
pub(super) struct Found {
    pub(super) response: Response<Body>,
    pub(super) file: PathBuf,
    pub(super) bytes: u64,
    /// For a part: the length of the whole resource, when known.
    pub(super) total: Option<u64>,
}

/// What a request wants of one file: all of it, or the part a range names.
pub(super) struct Wanted {
    pub(super) whole: PathBuf,
    pub(super) part: Option<Part>,
}

impl Wanted {
    /// The file a download of this becomes.
    pub(super) fn file(&self) -> &Path {
        self.part.as_ref().map_or(&self.whole, |part| &part.file)
    }

    /// The answer from disk. A part comes from the file that keeps it, else
    /// it is cut from the whole file.
    pub(super) fn on_disk(&self, kind: &'static str) -> Option<Found> {
        let found = |response, file: &Path, bytes, total| Found {
            response,
            file: file.to_path_buf(),
            bytes,
            total,
        };
        let whole_file = |(file, length)| {
            let response = from_file(file, length, kind);
            found(response, &self.whole, length, None)
        };
        let Some(part) = &self.part else {
            return open(&self.whole).map(whole_file);
        };
        let kept = open(&part.file);
        let total = totals().get(&part.file).copied();
        if let (Some((_, length)), Some(total)) = (&kept, total) {
            // A file longer than the range is not that part.
            if *length > 0 && *length - 1 <= part.to - part.from {
                let (file, length) = kept?;
                let last = part.from + length - 1;
                let response = partial(file, part.from, last, total, kind);
                return Some(found(response, &part.file, length, Some(total)));
            }
        }
        if let Some((mut file, size)) = open(&self.whole) {
            if part.from < size && file.seek(SeekFrom::Start(part.from)).is_ok() {
                let last = part.to.min(size - 1);
                let response = partial(file, part.from, last, size, kind);
                return Some(found(response, &self.whole, size, None));
            }
        }
        // As the JavaScript proxy answers a part without a total.
        kept.map(|(file, length)| {
            let response = from_file(file, length, kind);
            found(response, &part.file, length, None)
        })
    }
}

/// The same answer, which keeps the video in use until its body is dropped:
/// read to the end, or the player's connection gone.
pub(super) fn held(response: Response<Body>, hold: Hold) -> Response<Body> {
    response.map(|body| Held { body, _hold: hold }.boxed_unsync())
}

pub(super) struct Held {
    pub(super) body: Body,
    pub(super) _hold: Hold,
}

impl HttpBody for Held {
    type Data = Bytes;
    type Error = server::BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// The 206 answer for the bytes `from` to `to`, read from where `file` stands.
pub(super) fn partial(
    file: File,
    from: u64,
    to: u64,
    total: u64,
    kind: &'static str,
) -> Response<Body> {
    let mut response = from_file(file, to - from + 1, kind);
    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    if let Ok(range) = HeaderValue::try_from(format!("bytes {from}-{to}/{total}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// A file that can be served, and its length.
pub(super) fn open(path: &Path) -> Option<(File, u64)> {
    let file = File::open(path).ok()?;
    let about = file.metadata().ok().filter(|about| about.is_file())?;
    Some((file, about.len()))
}

/// The next `length` bytes of `file`.
pub(super) fn from_file(file: File, length: u64, kind: &'static str) -> Response<Body> {
    let (sender, body) = server::channel_body();
    tokio::task::spawn_blocking(move || read_into(&mut file.take(length), &sender));
    let mut response = Response::new(body);
    server::set(&mut response, CONTENT_TYPE, kind);
    response
        .headers_mut()
        .insert(CONTENT_LENGTH, HeaderValue::from(length));
    response
}

pub(super) fn read_into(file: &mut impl Read, sender: &mpsc::Sender<server::Chunk>) {
    let mut buffer = vec![0; READ_CHUNK];
    loop {
        let chunk = match file.read(&mut buffer) {
            Ok(0) => return,
            Ok(read) => Ok(Bytes::copy_from_slice(&buffer[..read])),
            Err(error) => Err(error.into()),
        };
        let failed = chunk.is_err();
        if sender.blocking_send(chunk).is_err() || failed {
            return;
        }
    }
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
