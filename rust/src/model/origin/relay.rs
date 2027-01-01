//! A transport whose hops are made outside the core, by the app's platform: the
//! core asks it to start, go on or stop a hop by a number, and the platform
//! tells back what arrived. What is told about a number that is not in
//! progress, or after the end of its hop, is ignored.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, RwLock};
use std::task::Waker;
use std::time::Duration;

use hyper::body::Bytes;
use hyper::header::{HeaderName, HeaderValue, CONTENT_ENCODING, CONTENT_LENGTH};
use hyper::{HeaderMap, StatusCode};

use super::relayed_hop::RelayedHop;
use super::transport::{Delimited, HopRequest, Pending, Transport};
use super::OriginError;

/// Longest silence of an origin, before and during the body.
pub const SILENCE: Duration = Duration::from_secs(30);
/// Bytes of one hop held in memory before the platform is told to pause.
pub(super) const PAUSE_AT: usize = 1024 * 1024;
/// A paused hop goes on once this little is left.
pub(super) const RESUME_AT: usize = 256 * 1024;

/// The platform decompressed the body: its encoding and length are not those of
/// the bytes that come.
pub const DECODED: u32 = 1;
/// A body that closes early is told apart from one that ended.
pub const DELIMITED: u32 = 2;

/// What the platform does for the core. No call waits for the network.
pub trait Platform: Send + Sync {
    /// Makes one request, following no redirect.
    fn start(&self, id: u64, request: &HopRequest);
    /// Goes on with a hop that was told to pause.
    fn resume(&self, id: u64);
    /// Stops a hop; nothing more needs to be told about it.
    fn cancel(&self, id: u64);
}

/// What the platform does after it passed on bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flow {
    Go,
    /// Pass on no more until `resume`. Said again for bytes that still come,
    /// so that a platform whose pause did not take can pause again.
    Pause,
    /// The hop is not in progress: stop it.
    Gone,
}

/// Where one hop stands.
#[derive(Default)]
pub(super) struct Hop {
    pub(super) head: Option<(StatusCode, HeaderMap)>,
    pub(super) delimited: Delimited,
    pub(super) chunks: VecDeque<Bytes>,
    pub(super) buffered: usize,
    pub(super) paused: bool,
    pub(super) end: Option<Result<(), OriginError>>,
    pub(super) waker: Option<Waker>,
}

impl Hop {
    pub(super) fn wake(&mut self) {
        if let Some(waker) = self.waker.take() {
            waker.wake();
        }
    }

    fn finish(&mut self, end: Result<(), OriginError>) {
        self.end = Some(end);
        self.wake();
    }
}

pub(super) type Shared = Arc<Mutex<Hop>>;

pub(super) fn lock(hop: &Mutex<Hop>) -> MutexGuard<'_, Hop> {
    hop.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Default)]
struct Inner {
    platform: RwLock<Option<Arc<dyn Platform>>>,
    hops: Mutex<HashMap<u64, Shared>>,
    next: AtomicU64,
}

/// The hops in progress. A clone is the same relay.
#[derive(Clone)]
pub struct Relay {
    inner: Arc<Inner>,
    silence: Duration,
}

impl Relay {
    /// A relay with no platform yet; it gives up on a hop that is silent for
    /// `silence`.
    pub fn new(silence: Duration) -> Self {
        Self {
            inner: Arc::default(),
            silence,
        }
    }

    /// The relay of this process, which the app's platform attaches to.
    pub fn shared() -> &'static Relay {
        static SHARED: OnceLock<Relay> = OnceLock::new();
        SHARED.get_or_init(|| Relay::new(SILENCE))
    }

    pub fn attach(&self, platform: Arc<dyn Platform>) {
        let slot = self.inner.platform.write();
        *slot.unwrap_or_else(PoisonError::into_inner) = Some(platform);
    }

    pub fn is_attached(&self) -> bool {
        self.platform().is_some()
    }

    pub(super) fn platform(&self) -> Option<Arc<dyn Platform>> {
        let platform = self.inner.platform.read();
        platform.unwrap_or_else(PoisonError::into_inner).clone()
    }

    pub(super) fn silence(&self) -> Duration {
        self.silence
    }

    fn hops(&self) -> MutexGuard<'_, HashMap<u64, Shared>> {
        let hops = self.inner.hops.lock();
        hops.unwrap_or_else(PoisonError::into_inner)
    }

    fn hop(&self, id: u64) -> Option<Shared> {
        self.hops().get(&id).cloned()
    }

    /// Takes the hop out, and stops it in the platform unless it had ended.
    pub(super) fn forget(&self, id: u64) {
        let Some(hop) = self.hops().remove(&id) else {
            return;
        };
        let over = lock(&hop).end.is_some();
        if let (false, Some(platform)) = (over, self.platform()) {
            platform.cancel(id);
        }
    }

    /// The status and headers of a hop, one `name:value` per line.
    pub fn respond(&self, id: u64, status: u16, headers: &[u8], flags: u32) {
        let Some(hop) = self.hop(id) else { return };
        let mut hop = lock(&hop);
        if hop.head.is_some() || hop.end.is_some() {
            return;
        }
        let Ok(status) = StatusCode::from_u16(status) else {
            return hop.finish(Err(OriginError::Unreachable));
        };
        let mut headers = header_map(headers);
        if flags & DECODED != 0 {
            headers.remove(CONTENT_ENCODING);
            headers.remove(CONTENT_LENGTH);
        }
        if flags & DELIMITED != 0 {
            hop.delimited.set();
        }
        hop.head = Some((status, headers));
        hop.wake();
    }

    /// The next bytes of the body of a hop.
    pub fn data(&self, id: u64, bytes: &[u8]) -> Flow {
        let Some(hop) = self.hop(id) else {
            return Flow::Gone;
        };
        let mut hop = lock(&hop);
        if hop.end.is_some() {
            return Flow::Gone;
        }
        // Bytes of no answer: dropping them would shorten the body.
        if hop.head.is_none() {
            hop.finish(Err(OriginError::Unreachable));
            return Flow::Gone;
        }
        if !bytes.is_empty() {
            hop.buffered += bytes.len();
            hop.chunks.push_back(Bytes::copy_from_slice(bytes));
            hop.wake();
        }
        if !hop.paused && hop.buffered < PAUSE_AT {
            return Flow::Go;
        }
        hop.paused = true;
        Flow::Pause
    }

    /// The end of a hop: `Ok` when the transport saw no fault.
    pub fn finish(&self, id: u64, end: Result<(), OriginError>, flags: u32) {
        let Some(hop) = self.hop(id) else { return };
        let mut hop = lock(&hop);
        if hop.end.is_some() {
            return;
        }
        if end.is_ok() && flags & DELIMITED != 0 {
            hop.delimited.set();
        }
        // An end without an answer is no success.
        let end = match (end, &hop.head) {
            (Ok(()), None) => Err(OriginError::Unreachable),
            (end, _) => end,
        };
        hop.finish(end);
    }
}

fn header_map(lines: &[u8]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for line in lines.split(|byte| *byte == b'\n') {
        let Some(colon) = line.iter().position(|byte| *byte == b':') else {
            continue;
        };
        let name = HeaderName::from_bytes(&line[..colon]);
        let value = HeaderValue::from_bytes(line[colon + 1..].trim_ascii());
        if let (Ok(name), Ok(value)) = (name, value) {
            headers.append(name, value);
        }
    }
    headers
}

impl Transport for Relay {
    fn send(&self, request: HopRequest) -> Pending {
        let relay = self.clone();
        Box::pin(async move {
            let Some(platform) = relay.platform() else {
                return Err(OriginError::NotReady);
            };
            let id = relay.inner.next.fetch_add(1, Ordering::Relaxed) + 1;
            let hop = Shared::default();
            relay.hops().insert(id, Arc::clone(&hop));
            // Made before the start: a caller that gives up stops the hop.
            let relayed = RelayedHop::new(relay, id, hop);
            platform.start(id, &request);
            relayed.answer().await
        })
    }
}
