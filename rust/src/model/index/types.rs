//! The values the index takes and gives.

use std::sync::Arc;

use super::Index;
use crate::model::registry::quoted;

/// Which policy decides, as the app names it: 0, 1 or 2.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PolicyKind {
    /// Nothing is ever evicted.
    Free,
    /// At most `capacity` videos.
    Lfu,
    /// At most `capacity` bytes.
    LfuSize,
}

impl PolicyKind {
    pub fn from_code(code: i32) -> Option<Self> {
        match code {
            0 => Some(Self::Free),
            1 => Some(Self::Lfu),
            2 => Some(Self::LfuSize),
            _ => None,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Free => "free",
            Self::Lfu => "lfu",
            Self::LfuSize => "lfu-size",
        }
    }
}

/// Why a call was refused; each has a stable name and code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexError {
    /// A value that is not what the call takes.
    BadArgument,
    /// No index was started.
    NoIndex,
    /// A capacity that is not a whole number above zero.
    BadLimit,
    /// The cache folder cannot be written.
    Unwritable,
    /// An eviction timeout that is not a whole number of milliseconds from 1 to
    /// `MAX_EVICTION_TIMEOUT_MS`.
    BadTimeout,
    /// A protect list that is not a JSON array of non-empty strings, or holds
    /// more than `MAX_PROTECTED` keys.
    BadProtect,
}

impl IndexError {
    pub fn code(self) -> i32 {
        match self {
            Self::BadArgument => -1,
            Self::NoIndex => -3,
            Self::BadLimit => -4,
            Self::Unwritable => -5,
            Self::BadTimeout => -6,
            Self::BadProtect => -7,
        }
    }

    /// The name of the setting the developer wrote, for a refused one.
    pub fn field(self) -> Option<&'static str> {
        match self {
            Self::BadTimeout => Some("evictionTimeoutMs"),
            Self::BadProtect => Some("cache.protect"),
            _ => None,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::BadArgument => "bad-argument",
            Self::NoIndex => "no-index",
            Self::BadLimit => "bad-limit",
            Self::Unwritable => "unwritable",
            Self::BadTimeout | Self::BadProtect => "bad-config",
        }
    }
}

/// One file of a video, as the app registers it.
pub struct NewFile<'a> {
    /// The file's name in the cache folder (an absolute path inside it is
    /// accepted and cut to its name).
    pub name: &'a str,
    /// What the app believes it holds; must be above 0. The size on disk is
    /// what is counted.
    pub bytes: u64,
    /// The length of the whole resource, for a part kept under its own name.
    pub total: Option<u64>,
}

/// Something the app should know about the index it was given.
#[derive(Clone, Debug)]
pub struct Notice {
    /// Unique in the process; the same notice also waits in the poll queue.
    pub id: u64,
    /// `index-damaged`, `index-unknown-version`, `index-empty`,
    /// `migration-skipped` or `index-write-failed`.
    pub code: &'static str,
    pub detail: String,
}

impl Notice {
    pub fn json(&self) -> String {
        format!(
            "{{\"kind\":\"notice\",\"id\":{},\"code\":\"{}\",\"detail\":{}}}",
            self.id,
            self.code,
            quoted(&self.detail)
        )
    }
}

/// What `Index::start` gives.
pub struct Started {
    pub index: Arc<Index>,
    pub notices: Vec<Notice>,
}

/// What became of an answer to an eviction request.
#[derive(Debug, PartialEq, Eq)]
pub enum Reply {
    /// The victims named were evicted; `skipped` were in use or already gone.
    Applied { evicted: usize, skipped: usize },
    /// Not the request waiting: late (its fallback ran) or unknown.
    Dropped(&'static str),
    /// The request is still waiting; the answer was not a valid one.
    Rejected(&'static str),
}
