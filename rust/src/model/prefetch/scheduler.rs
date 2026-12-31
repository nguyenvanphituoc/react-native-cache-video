//! The queue of videos, and the rules that start and pause their downloads.

use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};

use tokio::runtime::Handle;
use tokio::sync::watch;

use super::worker::{video, Failure, Fetch};
use super::{ConfigError, Refused, Status, MAX_CONCURRENCY, MAX_WINDOW};
use crate::model::log_ring as log;
use crate::model::registry::quoted;
use crate::model::Core;

struct State {
    window: usize,
    concurrency: usize,
    /// Whether downloads go on while the app is in the background.
    background: bool,
    in_background: bool,
    pending: VecDeque<String>,
    active: HashSet<String>,
    done: u64,
    failed: u64,
}

impl State {
    fn paused(&self) -> bool {
        self.in_background && !self.background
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
    /// Defaults until configured: a window of 3 videos, one at a time, going
    /// on in the background.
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
                pending: VecDeque::new(),
                active: HashSet::new(),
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
        let whole = |value: f64, least: f64, most: f64| {
            value.is_finite() && value.fract() == 0.0 && value >= least && value <= most
        };
        if !whole(window, 0.0, MAX_WINDOW) {
            return Err(ConfigError {
                field: "prefetchWindow",
            });
        }
        if !whole(concurrency, 1.0, MAX_CONCURRENCY) {
            return Err(ConfigError {
                field: "prefetchConcurrency",
            });
        }
        {
            let mut state = self.lock();
            state.window = window as usize;
            state.concurrency = concurrency as usize;
            state.background = background;
            let (window, queued) = (state.window, state.pending.len());
            state.pending.drain(window.min(queued)..);
            self.paused.send_replace(state.paused());
        }
        self.pump();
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

    /// Takes the first `window` of `addresses` as the videos to have, in their
    /// order: the ones waiting are replaced, the ones downloading go on. Returns
    /// how many of them are in the window.
    pub fn start(&self, addresses: &[String]) -> Result<usize, Refused> {
        let core = self.core.get().and_then(Weak::upgrade);
        if core.is_some_and(|core| core.cache.is_none()) {
            return Err(Refused::NoCache);
        }
        let accepted = {
            let mut state = self.lock();
            state.pending.clear();
            let mut taken = HashSet::new();
            for address in addresses.iter().take(state.window) {
                if !address.is_empty()
                    && taken.insert(address.clone())
                    && !state.active.contains(address)
                {
                    state.pending.push_back(address.clone());
                }
            }
            taken.len()
        };
        self.pump();
        Ok(accepted)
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
        let mut starting = Vec::new();
        {
            let mut state = self.lock();
            while !state.paused() && state.active.len() < state.concurrency {
                let Some(address) = state.pending.pop_front() else {
                    break;
                };
                state.active.insert(address.clone());
                starting.push(address);
            }
        }
        for address in starting {
            let core = Arc::clone(&core);
            self.handle.spawn(async move {
                // A job that panics ends as a failure, not as a video that
                // downloads for ever.
                let work = tokio::spawn({
                    let (core, address) = (Arc::clone(&core), address.clone());
                    async move { video(&core, &address).await }
                });
                let outcome = work.await.unwrap_or(Err(Failure::of("panic")));
                core.prefetch.finish(&address, outcome);
            });
        }
    }

    fn finish(&self, address: &str, outcome: Result<(), Failure>) {
        {
            let mut state = self.lock();
            state.active.remove(address);
            match &outcome {
                Ok(()) => state.done += 1,
                Err(_) => state.failed += 1,
            }
        }
        let resource = quoted(&log::resource(address));
        match outcome {
            Ok(()) => log::write(
                "info",
                "prefetch_done",
                &format!(",\"resource\":{resource}"),
            ),
            Err(Failure { reason, status }) => log::write(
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
