//! The prefetch scheduler. The app hands over the videos around the one on
//! screen; the first `window` of them are downloaded into the cache,
//! `concurrency` videos at a time, on the server's own runtime. The work for a
//! video that leaves the window is stopped, unless a player reads what it was
//! downloading, and no new file is started while a player downloads. Nothing
//! here waits for the app to poll: a failure is a log event, and the poll only
//! reads what happened.
//!
//! A video is one address. A playlist is fetched like a request for it, then
//! its map, its key and its first segments (of a master playlist, the first
//! variant only, which is what a player starts with); anything else is fetched
//! whole. A file already on disk is not fetched again and is not counted as an
//! access.

use std::sync::Arc;

use tokio::sync::watch;

mod scheduler;
mod worker;

pub use scheduler::Prefetch;
pub(crate) use worker::{Failure, Target};

/// The segments of a video that are fetched when the app does not say.
const DEFAULT_SEGMENTS: usize = 3;
/// The name the app knows that setting by.
pub(crate) const SEGMENT_FIELD: &str = "prefetch.segmentCount";

/// The downloads players wait for.
#[derive(Default)]
pub(crate) struct Players(Arc<watch::Sender<usize>>);

/// One of them, until it is dropped.
pub(crate) struct Live(Arc<watch::Sender<usize>>);

impl Players {
    pub fn enter(&self) -> Live {
        self.0.send_modify(|count| *count += 1);
        Live(Arc::clone(&self.0))
    }

    /// Returns once no player is downloading.
    pub async fn gone(&self) {
        let _ = self.0.subscribe().wait_for(|count| *count == 0).await;
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count -= 1);
    }
}

/// The most videos in a window.
pub const MAX_WINDOW: f64 = 1000.0;
/// The most videos downloading at once.
pub const MAX_CONCURRENCY: f64 = 16.0;
/// Playlists inside playlists that are followed.
const MAX_DEPTH: u8 = 3;
/// Files of one video fetched at the same time.
const FILES_AT_ONCE: usize = 4;
/// Addresses one video may bring, so a hostile playlist ends.
const MAX_FILES: usize = 100_000;

/// A setting that was refused, with the name of the field the developer wrote.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConfigError {
    pub field: &'static str,
}

/// Why a call did nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// The server keeps no cache, so there is nothing to fill.
    NoCache,
}

/// What the scheduler is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    pub queued: usize,
    pub active: usize,
    pub done: u64,
    pub failed: u64,
    pub paused: bool,
}

impl Status {
    /// Nothing waits and nothing downloads.
    pub fn idle(&self) -> bool {
        self.queued == 0 && self.active == 0
    }

    pub fn json(&self) -> String {
        format!(
            "{{\"code\":0,\"queued\":{},\"active\":{},\"done\":{},\"failed\":{},\"paused\":{}}}",
            self.queued, self.active, self.done, self.failed, self.paused
        )
    }
}
