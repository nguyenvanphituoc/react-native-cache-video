//! The prefetch scheduler. The app hands over a list of addresses; the first
//! `window` of them are downloaded into the cache, `concurrency` videos at a
//! time, on the server's own runtime. Nothing here waits for the app to poll:
//! a failure is a log event, and the poll only reads what happened.
//!
//! A video is one address. A playlist is fetched like a request for it, then
//! its segments one after the other (of a master playlist, the first variant
//! only, which is what a player starts with); anything else is fetched whole.
//! A file already on disk is not fetched again and is not counted as an access.

use std::collections::{HashSet, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, Weak};

use http_body_util::BodyExt;
use hyper::header::{HeaderValue, ACCEPT_ENCODING};
use hyper::{HeaderMap, Method};
use tokio::runtime::Handle;
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::cache_name;
use crate::download;
use crate::log;
use crate::origin;
use crate::playlist;
use crate::registry::quoted;
use crate::server::{Core, ORIGIN_PARAMETER};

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
}

/// Why one video did not finish.
struct Failure {
    reason: &'static str,
    status: u16,
}

impl Failure {
    fn of(reason: &'static str) -> Self {
        Self { reason, status: 0 }
    }
}

impl Prefetch {
    /// Defaults until configured: a window of 3 videos, one at a time, going
    /// on in the background.
    pub(crate) fn new(handle: Handle) -> Self {
        Self {
            handle,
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
    async fn resumed(&self) {
        let mut paused = self.paused.subscribe();
        let _ = paused.wait_for(|paused| !*paused).await;
    }
}

/// Downloads the video at `address`: the file, or the playlist and what it lists.
/// What a playlist lists is fetched `FILES_AT_ONCE` at a time, the first ones
/// first; the playlists those list follow when the level is done.
async fn video(core: &Arc<Core>, address: &str) -> Result<(), Failure> {
    let mut seen = HashSet::new();
    let mut level = vec![address.to_string()];
    for depth in 0..=MAX_DEPTH {
        level.retain(|address| seen.len() <= MAX_FILES && seen.insert(address.clone()));
        if level.is_empty() {
            break;
        }
        let mut listed: Vec<Vec<String>> = vec![Vec::new(); level.len()];
        let mut jobs = JoinSet::new();
        let mut next = 0;
        while next < level.len() || !jobs.is_empty() {
            while next < level.len() && jobs.len() < FILES_AT_ONCE {
                let (core, address, at) = (Arc::clone(core), level[next].clone(), next);
                jobs.spawn(async move { (at, file(&core, &address).await) });
                next += 1;
            }
            match jobs.join_next().await {
                Some(Ok((at, Ok(found)))) => listed[at] = found,
                Some(Ok((_, Err(failure)))) => return Err(failure),
                Some(Err(_)) => return Err(Failure::of("panic")),
                None => {}
            }
        }
        level = if depth < MAX_DEPTH {
            listed.into_iter().flatten().collect()
        } else {
            Vec::new()
        };
    }
    Ok(())
}

/// Fetches one address, and returns the addresses it lists when it is a playlist.
async fn file(core: &Arc<Core>, address: &str) -> Result<Vec<String>, Failure> {
    core.prefetch.resumed().await;
    let Some(cache) = core.cache.as_ref() else {
        return Err(Failure::of("no-cache"));
    };
    if !origin::is_web_address(address) {
        return Err(Failure::of("bad-address"));
    }
    let name = core
        .names
        .get(address)
        .or_else(|| cache_name::file_name(address, &cache.denylist));
    let (Some(name), Some(url)) = (name, cache_name::parse(address)) else {
        return Err(Failure::of("no-key"));
    };
    let path = cache_name::file_in(&cache.folder, &name);
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    let playlist = cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8");
    if !playlist
        && path
            .metadata()
            .is_ok_and(|about| about.is_file() && about.len() > 0)
    {
        return Ok(Vec::new());
    }
    let response = if playlist {
        playlist::answer(core, address, &url, &name, headers).await
    } else {
        let request = log::next_request();
        download::answer(
            Arc::clone(core),
            Method::GET,
            address.to_string(),
            Some(path),
            headers,
            request,
        )
        .await
    };
    let status = response.status();
    if !status.is_success() {
        return Err(Failure {
            reason: "origin-status",
            status: status.as_u16(),
        });
    }
    let mut body = response.into_body();
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| Failure::of("cut-off"))?;
        // Only a playlist is read; the bytes of a file are not kept in memory.
        if playlist {
            if let Some(data) = frame.data_ref() {
                bytes.extend_from_slice(data);
            }
        }
    }
    if !playlist {
        return Ok(Vec::new());
    }
    Ok(String::from_utf8(bytes)
        .map(|text| listed(&text))
        .unwrap_or_default())
}

/// The origin addresses in a playlist as the server served it.
fn listed(text: &str) -> Vec<String> {
    let mut master = false;
    let mut variant = false;
    let mut first_variant = None;
    let mut found = Vec::new();
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if line.starts_with('#') {
            if line.starts_with("#EXT-X-STREAM-INF") {
                (master, variant) = (true, true);
                continue;
            }
            let mut rest = line;
            while let Some(at) = rest.find("URI=\"") {
                rest = &rest[at + 5..];
                let Some(end) = rest.find('"') else {
                    break;
                };
                found.extend(origin_of(&rest[..end]));
                rest = &rest[end..];
            }
        } else if let Some(address) = origin_of(line) {
            if variant {
                first_variant = first_variant.or(Some(address));
                variant = false;
            } else {
                found.push(address);
            }
        }
    }
    if master {
        first_variant.into_iter().collect()
    } else {
        found
    }
}

/// The origin address a served address stands for.
fn origin_of(served: &str) -> Option<String> {
    reqwest::Url::parse(served)
        .ok()?
        .query_pairs()
        .find(|(name, _)| name == ORIGIN_PARAMETER)
        .map(|(_, value)| value.into_owned())
}
