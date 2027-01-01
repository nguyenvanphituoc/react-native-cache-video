//! The core's cache index: the one record of what is cached in a folder, and
//! the eviction by the three built-in policies of the JavaScript library
//! (`FreePolicy`, `LFUPolicy`, `LFUSizePolicy`), which pick the same victims
//! here as `src/Provider/MemoryCache*.ts` do there.
//!
//! The index is made only when the app asks for it (`Index::start`, with the
//! folder flagged as owned by the index); nothing here runs for the default
//! proxy, a custom policy or a `urlKeyExtractor`. It is one file in the cache
//! folder, written whole as a temporary file and renamed, so a reader sees the
//! old index or the new one. Its name starts with `rncv-core-`, which neither
//! the JavaScript registry (`react-native-cache-video`) nor a cached file
//! (`react-native-cache-video-<name>`) does. The core reads the old JavaScript
//! registry once, to carry it over, and never writes or deletes it; the marker
//! that it was read lives in the index.
//!
//! A video is an *owner*: the name of its main file (the playlist, or the MP4)
//! and the files that go with it. Only files named `react-native-cache-video-…`
//! are ever indexed, evicted or adopted.
//!
//! Locks: the journal may call into the index while it holds its own lock, so
//! the index never calls the journal.

use std::sync::atomic::AtomicU64;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

mod evict;
mod handle;
mod journal;
mod json;
mod load;
mod loose;
mod migrate;
mod policy;
mod request;
mod state;
mod types;

pub use handle::{Hold, Index};
pub(crate) use load::empty;
pub use types::{IndexError, NewFile, Notice, PolicyKind, Reply, Started};

/// The index file, in the cache folder.
pub const INDEX_FILE: &str = "rncv-core-index.json";
/// Where the next index is written before it is renamed to `INDEX_FILE`.
const INDEX_TEMP: &str = "rncv-core-index.json.tmp";
/// A damaged index is kept under this name and a number.
const DAMAGED: &str = "rncv-core-index.damaged-";
/// The JavaScript registry, which the core only reads.
const REGISTRY_FILE: &str = "react-native-cache-video";
/// What every cached file's name starts with.
const DATA_PREFIX: &str = "react-native-cache-video-";
/// What follows the index file: the changes made since it was written, one per
/// line, used while the index is big. The first line names the index file it
/// belongs to.
const JOURNAL_FILE: &str = "rncv-core-index.journal";
/// Up to this many videos the whole index is rewritten at each change.
const WHOLE_UNTIL: usize = 64;
/// The changes in memory that force a write.
const MAX_OPS: usize = 4096;
/// The most candidates one eviction request carries (the oldest by use).
const MAX_CANDIDATES: usize = 100;
/// What the app is given when it names no eviction timeout.
pub const DEFAULT_EVICTION_TIMEOUT_MS: f64 = 2000.0;
/// The longest eviction timeout accepted.
pub const MAX_EVICTION_TIMEOUT_MS: f64 = 60_000.0;
/// The most keys a protect list may hold.
pub const MAX_PROTECTED: usize = 10_000;
/// The requests whose answer is no longer wanted, kept to tell late from unknown.
const REMEMBERED_EXPIRED: usize = 64;
/// A download in progress, as `download.rs` names it.
const PART_SUFFIX: &str = ".core.part";
const VERSION: u64 = 1;
/// A read does not write the index at once; a change of structure does.
const ACCESS_WRITE_EVERY: Duration = Duration::from_secs(5);
const MAX_KEY: usize = 1024;
/// JavaScript's `LFUSizePolicy` passes over this many candidates at most.
const CANDIDATES: usize = 10;
/// ... and never takes the last entries.
const KEEP_AT_LEAST: usize = 2;
/// The largest count a JSON number holds exactly.
const MAX_EXACT: f64 = 9_007_199_254_740_992.0;

static NOTICES: AtomicU64 = AtomicU64::new(1);
static EVICTION_REQUESTS: AtomicU64 = AtomicU64::new(1);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3)
    })
}

/// The name of a file at the end of a path of the JavaScript registry.
fn base_name(path: &str) -> Option<String> {
    let name = path.rsplit('/').next()?;
    (name.starts_with(DATA_PREFIX) && valid_name(name)).then(|| name.to_string())
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY && !key.contains('\0')
}

/// A file of the cache: relative, in the folder itself, named as the cache
/// names its files.
fn valid_name(name: &str) -> bool {
    name.starts_with(DATA_PREFIX)
        && name.len() <= 255
        && !name.contains(['/', '\\', '\0'])
        && !name.contains("..")
        && !name.ends_with(PART_SUFFIX)
        && !name.ends_with(".part")
}
