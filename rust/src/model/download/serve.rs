//! A download as it is served: the body is in its temporary file, and each
//! reader takes it from there at its own pace. Once the disk takes nothing
//! more, what follows is held in a window in memory, and the download waits for
//! the slowest reader rather than let the window grow.

use std::collections::{BTreeMap, VecDeque};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::os::unix::fs::FileExt;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hyper::body::Bytes;
use hyper::StatusCode;
use tokio::sync::{watch, Notify};

use super::answered::Answered;
use super::ORIGIN_ERROR;

/// The most of a body that is held in memory when the disk takes nothing.
const WINDOW: usize = 4 * 1024 * 1024;
/// The most one read of the file gives.
const PIECE: u64 = 64 * 1024;

/// Where a download stands.
#[derive(Default)]
struct Progress {
    head: Option<Result<Answered, (StatusCode, String)>>,
    /// Bytes of the body that have arrived.
    received: u64,
    /// `Some(false)` when the body did not arrive whole.
    end: Option<bool>,
}

/// Where the bytes are.
#[derive(Default)]
struct Kept {
    /// The temporary file; it holds the first `on_disk` bytes of the body.
    file: Option<Arc<File>>,
    on_disk: u64,
    /// The disk takes nothing more: what follows goes to `window`.
    lost: bool,
    window: VecDeque<Bytes>,
    /// Where `window` begins: past `on_disk` once bytes were let go.
    start: u64,
    held: usize,
    /// Where each reader is.
    readers: BTreeMap<u64, u64>,
    joined: u64,
}

impl Kept {
    /// Takes `chunk` to the disk, else to the window.
    fn put(&mut self, chunk: &Bytes) {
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
    fn trim(&mut self) -> bool {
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
    fn window_at(&self, at: u64, most: u64) -> Option<Bytes> {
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

#[derive(Default)]
struct Spool {
    kept: Mutex<Kept>,
    /// A reader moved on or left.
    moved: Notify,
}

impl Spool {
    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A download in progress, as a request joins it.
#[derive(Clone)]
pub(crate) struct Download {
    progress: watch::Receiver<Progress>,
    spool: Arc<Spool>,
}

impl Download {
    /// A download not yet answered: what its task writes to, and what joins it.
    pub fn new() -> (Feed, Self) {
        let (progress, receiver) = watch::channel(Progress::default());
        let spool = Arc::new(Spool::default());
        let feed = Feed {
            progress,
            spool: Arc::clone(&spool),
        };
        let download = Self {
            progress: receiver,
            spool,
        };
        (feed, download)
    }

    /// A reader of the body from byte `from`; `None` when bytes from there on
    /// were already let go.
    pub fn reader(&self, from: u64) -> Option<Reader> {
        let mut kept = self.spool.lock();
        if kept.start > kept.on_disk && from < kept.start {
            return None;
        }
        kept.joined += 1;
        let id = kept.joined;
        kept.readers.insert(id, from);
        Some(Reader {
            download: self.clone(),
            id,
            at: from,
        })
    }
}

/// The writing end of a download.
pub(crate) struct Feed {
    progress: watch::Sender<Progress>,
    spool: Arc<Spool>,
}

impl Feed {
    /// Makes the temporary file the body goes to.
    pub fn open(&self, temp: &Path) {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(true)
            .open(temp);
        let mut kept = self.spool.lock();
        match file {
            Ok(file) => kept.file = Some(Arc::new(file)),
            Err(_) => kept.lost = true,
        }
    }

    /// What the origin said, or the answer that stands in for it.
    pub fn head(&self, head: Result<Answered, (StatusCode, String)>) {
        self.progress.send_modify(|p| p.head = Some(head));
    }

    /// Passes on the next bytes of the body, and waits while the window is
    /// full.
    pub async fn push(&self, chunk: Bytes) {
        self.spool.lock().put(&chunk);
        self.progress
            .send_modify(|p| p.received += chunk.len() as u64);
        while !self.spool.lock().trim() {
            // A move made since the look leaves a permit, so none is missed.
            self.spool.moved.notified().await;
        }
    }

    /// Whether all that was passed on is in the file.
    pub fn on_disk(&self) -> bool {
        !self.spool.lock().lost
    }

    pub fn end(&self, whole: bool) {
        self.progress.send_modify(|p| p.end = Some(whole));
    }
}

/// Why the length of a body cannot be had by waiting for its end.
pub(crate) enum Unended {
    /// The body did not arrive whole.
    Cut,
    /// The disk takes nothing, so the body cannot be held until it ends.
    NotHeld,
}

/// One reader of a download. The bytes from where it stands stay at hand.
pub(crate) struct Reader {
    download: Download,
    id: u64,
    at: u64,
}

impl Reader {
    /// What the origin said before the body.
    pub async fn head(&mut self) -> Result<Answered, (StatusCode, String)> {
        let progress = &mut self.download.progress;
        let head = match progress.wait_for(|p| p.head.is_some()).await {
            Ok(p) => p.head.clone(),
            Err(_) => None,
        };
        head.unwrap_or_else(|| Err((StatusCode::BAD_GATEWAY, ORIGIN_ERROR.into())))
    }

    /// Moves on to byte `at`; never back.
    pub fn skip_to(&mut self, at: u64) {
        self.at = self.at.max(at);
        let spool = &self.download.spool;
        spool.lock().readers.insert(self.id, self.at);
        spool.moved.notify_one();
    }

    /// Waits for the byte the reader stands at; `false` when it never comes.
    pub async fn arrived(&mut self) -> bool {
        loop {
            let (received, ended) = {
                let p = self.download.progress.borrow_and_update();
                (p.received, p.end.is_some())
            };
            if received > self.at {
                return true;
            }
            if ended || self.download.progress.changed().await.is_err() {
                return false;
            }
        }
    }

    /// Waits for the end of the body, and gives its length.
    pub async fn length(&mut self) -> Result<u64, Unended> {
        loop {
            let (received, end) = {
                let p = self.download.progress.borrow_and_update();
                (p.received, p.end)
            };
            match end {
                Some(true) => return Ok(received),
                Some(false) => return Err(Unended::Cut),
                None if self.download.spool.lock().lost => return Err(Unended::NotHeld),
                None => {
                    if self.download.progress.changed().await.is_err() {
                        return Err(Unended::Cut);
                    }
                }
            }
        }
    }

    /// The next bytes before `until`, `u64::MAX` for the whole body; `None`
    /// when there are no more to give, an error when the body ends too soon.
    pub async fn next(&mut self, until: u64) -> Option<Result<Bytes, ()>> {
        loop {
            if self.at >= until {
                return None;
            }
            let (received, end) = {
                let p = self.download.progress.borrow_and_update();
                (p.received, p.end)
            };
            if self.at < received {
                let most = (until.min(received) - self.at).min(PIECE);
                let Some(bytes) = self.read(most) else {
                    return Some(Err(()));
                };
                self.skip_to(self.at + bytes.len() as u64);
                return Some(Ok(bytes));
            }
            match end {
                Some(true) if until == u64::MAX => return None,
                Some(_) => return Some(Err(())),
                None => {
                    if self.download.progress.changed().await.is_err() {
                        return Some(Err(()));
                    }
                }
            }
        }
    }

    /// At most `most` bytes from where the reader stands.
    fn read(&self, most: u64) -> Option<Bytes> {
        let (file, length) = {
            let kept = self.download.spool.lock();
            if self.at >= kept.on_disk {
                return kept.window_at(self.at, most);
            }
            (kept.file.clone()?, most.min(kept.on_disk - self.at))
        };
        let mut buffer = vec![0; length as usize];
        file.read_exact_at(&mut buffer, self.at).ok()?;
        Some(buffer.into())
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let spool = &self.download.spool;
        spool.lock().readers.remove(&self.id);
        spool.moved.notify_one();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A disk that fails half way: what it took stays readable, what follows
    /// comes from the window, and a reader too late for that is refused.
    #[test]
    fn serves_from_file_then_window_when_the_disk_stops_taking_bytes() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .build()
            .unwrap();
        let temp = std::env::temp_dir().join(format!("rncv-spool-{}", std::process::id()));
        let large = Bytes::from(vec![7u8; WINDOW + 1]);
        let (feed, download) = Download::new();
        feed.open(&temp);
        let mut reader = download.reader(0).expect("a new download");

        let body = runtime.block_on(async {
            feed.push(Bytes::from_static(b"disk")).await;
            // From here every write fails: the handle is for reading only.
            feed.spool.lock().file = File::open(&temp).ok().map(Arc::new);
            let chunk = large.clone();
            let pushed = tokio::spawn(async move {
                feed.push(chunk).await;
                feed
            });
            let mut body = Vec::new();
            while body.len() < 4 + large.len() {
                let piece = reader.next(u64::MAX).await.unwrap().unwrap();
                body.extend_from_slice(&piece);
            }
            assert!(!pushed.await.unwrap().on_disk());
            body
        });
        let _ = std::fs::remove_file(&temp);

        assert_eq!(&body[..4], b"disk");
        assert!(body[4..] == large[..]);
        assert!(download.reader(0).is_none(), "its first bytes are gone");
        assert!(download.reader(4 + large.len() as u64).is_some());
    }
}
