//! The window of videos, and the rules that start, stop and pause their
//! downloads.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};

use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::task::AbortHandle;

use super::worker::{video, Failure, Fetch};
use super::{ConfigError, Refused, Status, DEFAULT_SEGMENTS, MAX_CONCURRENCY, MAX_FILES};
use super::{MAX_WINDOW, SEGMENT_FIELD};
use crate::model::log_ring as log;
use crate::model::registry::quoted;
use crate::model::Core;

struct State {
    window: usize,
    concurrency: usize,
    /// Whether downloads go on while the app is in the background.
    background: bool,
    in_background: bool,
    /// The segments fetched of each video.
    segments: usize,
    /// The videos of the window, in its order.
    wanted: Vec<String>,
    /// The videos asked for one by one; a new window does not stop them.
    added: HashSet<String>,
    pending: VecDeque<String>,
    /// The videos downloading, each with its number and what stops it.
    active: HashMap<String, (u64, AbortHandle)>,
    /// What became of the videos tried: the files they brought, or none when
    /// they failed.
    ended: HashMap<String, Option<Vec<PathBuf>>>,
    started: u64,
    done: u64,
    failed: u64,
}

impl State {
    fn paused(&self) -> bool {
        self.in_background && !self.background
    }

    /// Whether there is nothing to do for `address`: tried and not to be tried
    /// again, or all it brought is still there.
    fn has(&self, address: &str) -> bool {
        match self.ended.get(address) {
            Some(Some(files)) => files.iter().all(|file| file.is_file()),
            Some(None) => true,
            None => false,
        }
    }

    fn queue(&mut self, address: &str) {
        let waiting = self.pending.iter().any(|queued| queued == address);
        if !waiting && !self.active.contains_key(address) && !self.has(address) {
            self.pending.push_back(address.to_string());
        }
    }

    /// Puts the window's videos that wait ahead of the others, in its order.
    fn window_first(&mut self) {
        let wanted = &self.wanted;
        let place = |address: &String| wanted.iter().position(|a| a == address);
        self.pending
            .make_contiguous()
            .sort_by_key(|address| place(address).unwrap_or(usize::MAX));
    }

    /// Stops and forgets every video that `keep` does not hold.
    fn keep_only(&mut self, keep: impl Fn(&str) -> bool) {
        self.pending.retain(|address| keep(address));
        self.active.retain(|address, (_, job)| {
            let kept = keep(address);
            if !kept {
                job.abort();
            }
            kept
        });
        self.ended.retain(|address, _| keep(address));
    }

    /// Stops what is neither in the window nor asked for by itself.
    fn leave(&mut self) {
        let (wanted, added) = (self.wanted.clone(), self.added.clone());
        self.keep_only(|address| wanted.iter().any(|a| a == address) || added.contains(address));
    }
}

pub struct Prefetch {
    handle: Handle,
    core: OnceLock<Weak<Core>>,
    state: Mutex<State>,
    paused: watch::Sender<bool>,
    /// How one address is asked for.
    pub(super) fetch: Fetch,
}

impl Prefetch {
    /// Defaults until configured: a window of 3 videos, one at a time, the
    /// first 3 segments of each, going on in the background.
    pub(crate) fn new(handle: Handle, fetch: Fetch) -> Self {
        Self {
            handle,
            fetch,
            core: OnceLock::new(),
            state: Mutex::new(State {
                window: 3,
                concurrency: 1,
                background: true,
                in_background: false,
                segments: DEFAULT_SEGMENTS,
                wanted: Vec::new(),
                added: HashSet::new(),
                pending: VecDeque::new(),
                active: HashMap::new(),
                ended: HashMap::new(),
                started: 0,
                done: 0,
                failed: 0,
            }),
            paused: watch::channel(false).0,
        }
    }

    /// The core this scheduler downloads for; held weakly, so the core can end.
    pub(crate) fn bind(&self, core: Weak<Core>) {
        let _ = self.core.set(core);
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Sets the window (a whole number from 0 to `MAX_WINDOW`), the videos
    /// downloading at once (1 to `MAX_CONCURRENCY`) and whether the app's
    /// background lets the downloads go on. Both numbers are checked before
    /// either is used; a refused call changes nothing.
    pub fn configure(
        &self,
        window: f64,
        concurrency: f64,
        background: bool,
    ) -> Result<(), ConfigError> {
        let window = whole(window, 0.0, MAX_WINDOW, "prefetchWindow")?;
        let concurrency = whole(concurrency, 1.0, MAX_CONCURRENCY, "prefetchConcurrency")?;
        {
            let mut state = self.lock();
            state.window = window;
            state.concurrency = concurrency;
            state.background = background;
            state.wanted.truncate(window);
            state.leave();
            self.paused.send_replace(state.paused());
        }
        self.pump();
        Ok(())
    }

    /// Sets the segments fetched of each video, a whole number from 0. A
    /// refused value leaves the old one.
    pub fn set_segment_count(&self, count: f64) -> Result<(), ConfigError> {
        let count = whole(count, 0.0, MAX_FILES as f64, SEGMENT_FIELD)?;
        let mut state = self.lock();
        if state.segments != count {
            state.segments = count;
            state.ended.clear();
        }
        Ok(())
    }

    /// Tells the scheduler that the app went to the background or came back.
    /// With background prefetch off the downloads pause at the end of the file
    /// they are on, and go on when the app is back.
    pub fn set_in_background(&self, in_background: bool) {
        {
            let mut state = self.lock();
            state.in_background = in_background;
            self.paused.send_replace(state.paused());
        }
        self.pump();
    }

    /// Takes the first `window` of `addresses` as the window, in their order.
    /// Its videos go ahead of those asked for one by one. The work for a video
    /// that left it is stopped, unless it was asked for by itself too, the
    /// videos that stay go on, and the same window again changes nothing.
    /// Returns how many videos are in the window.
    pub fn start(&self, addresses: &[String]) -> Result<usize, Refused> {
        self.has_cache()?;
        let accepted = {
            let mut state = self.lock();
            let mut taken = HashSet::new();
            let wanted: Vec<String> = addresses
                .iter()
                .take(state.window)
                .filter(|address| !address.is_empty() && taken.insert(address.as_str()))
                .cloned()
                .collect();
            if wanted != state.wanted {
                state.ended.retain(|_, files| files.is_some());
            }
            state.wanted = wanted;
            state.leave();
            let added = state.added.clone();
            state.pending.retain(|address| added.contains(address));
            for address in state.wanted.clone() {
                state.queue(&address);
            }
            state.window_first();
            state.wanted.len()
        };
        self.pump();
        Ok(accepted)
    }

    /// Downloads `addresses` too, ahead of the ones asked for before them and
    /// behind the window, which is not changed. Returns how many different
    /// addresses were taken.
    pub fn add(&self, addresses: &[String]) -> Result<usize, Refused> {
        self.has_cache()?;
        let accepted = {
            let mut state = self.lock();
            let mut taken = HashSet::new();
            let waited = state.pending.len();
            for address in addresses {
                if address.is_empty() || !taken.insert(address.as_str()) {
                    continue;
                }
                state
                    .ended
                    .retain(|a, files| a != address || files.is_some());
                if !state.has(address) {
                    state.added.insert(address.clone());
                    state.queue(address);
                }
            }
            let new = state.pending.len() - waited;
            state.pending.rotate_right(new);
            state.window_first();
            taken.len()
        };
        self.pump();
        Ok(accepted)
    }

    /// Stops and forgets the videos that `gone` names.
    pub(crate) fn drop_videos(&self, gone: impl Fn(&str) -> bool) {
        {
            let mut state = self.lock();
            state.wanted.retain(|address| !gone(address));
            state.added.retain(|address| !gone(address));
            state.keep_only(|address| !gone(address));
        }
        self.pump();
    }

    /// The cache keys changed: what was brought is under other names now.
    pub(crate) fn forget_ended(&self) {
        self.lock().ended.clear();
    }

    fn has_cache(&self) -> Result<(), Refused> {
        let core = self.core.get().and_then(Weak::upgrade);
        match core.is_some_and(|core| core.cache.is_none()) {
            true => Err(Refused::NoCache),
            false => Ok(()),
        }
    }

    pub fn status(&self) -> Status {
        let state = self.lock();
        Status {
            queued: state.pending.len(),
            active: state.active.len(),
            done: state.done,
            failed: state.failed,
            paused: state.paused(),
        }
    }

    /// Starts what the window and the concurrency allow.
    fn pump(&self) {
        let Some(core) = self.core.get().and_then(Weak::upgrade) else {
            return;
        };
        let mut state = self.lock();
        while !state.paused() && state.active.len() < state.concurrency {
            let Some(address) = state.pending.pop_front() else {
                break;
            };
            state.started += 1;
            let number = state.started;
            let work = self
                .handle
                .spawn(video(Arc::clone(&core), address.clone(), state.segments));
            state
                .active
                .insert(address.clone(), (number, work.abort_handle()));
            let core = Arc::clone(&core);
            self.handle.spawn(async move {
                match work.await {
                    Ok(outcome) => core.prefetch.finish(&address, number, outcome),
                    // Stopped by the window: there is nothing to say.
                    Err(error) if error.is_cancelled() => {}
                    // A job that panics ends as a failure, not as a video
                    // that downloads for ever.
                    Err(_) => core
                        .prefetch
                        .finish(&address, number, Err(Failure::of("panic"))),
                }
            });
        }
    }

    fn finish(&self, address: &str, number: u64, outcome: Result<Vec<PathBuf>, Failure>) {
        let resource = quoted(&log::resource(address));
        let failure = {
            let mut state = self.lock();
            // A job stopped and started again has another number.
            if state.active.get(address).map(|(number, _)| *number) != Some(number) {
                return;
            }
            state.active.remove(address);
            state.added.remove(address);
            let (files, failure) = match outcome {
                Ok(files) => (Some(files), None),
                Err(failure) => (None, Some(failure)),
            };
            state.done += u64::from(failure.is_none());
            state.failed += u64::from(failure.is_some());
            state.ended.insert(address.to_string(), files);
            failure
        };
        match failure {
            None => log::write(
                "info",
                "prefetch_done",
                &format!(",\"resource\":{resource}"),
            ),
            Some(Failure { reason, status }) => log::write(
                "warn",
                "prefetch_failed",
                &format!(",\"resource\":{resource},\"reason\":\"{reason}\",\"status\":{status}"),
            ),
        }
        self.pump();
    }

    /// Returns once the downloads are not paused.
    pub(super) async fn resumed(&self) {
        let mut paused = self.paused.subscribe();
        let _ = paused.wait_for(|paused| !*paused).await;
    }
}

/// `value` as a whole number from `least` to `most`, else `field` is refused.
fn whole(value: f64, least: f64, most: f64, field: &'static str) -> Result<usize, ConfigError> {
    let fits = value.is_finite() && value.fract() == 0.0 && value >= least && value <= most;
    fits.then_some(value as usize).ok_or(ConfigError { field })
}
