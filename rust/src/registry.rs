//! What the core tells the app's cache index about the files it writes, and
//! what the app tells the core to stop writing. The index itself stays in the
//! app: it takes the reports, and before it deletes a video it cancels it here,
//! after which nothing more of that video is written until its playlist is
//! asked for again.
//!
//! A video is known by the name of its playlist file. A file belongs to the
//! playlist served last, as in the JavaScript proxy.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use crate::index::{Hold, Index, NewFile};
use crate::log;

#[derive(Default)]
pub struct Journal(Mutex<State>);

#[derive(Default)]
struct State {
    videos: HashMap<String, Video>,
    /// The playlist served last; empty before the first one.
    current: String,
    /// Reports not yet taken, each with the video it is about.
    reports: Vec<(String, String)>,
    /// The index that decides eviction for the folder, when the app asked for
    /// one. Then the files and playlists written here are registered in it
    /// and not reported to the app.
    index: Option<Arc<Index>>,
}

#[derive(Default)]
struct Video {
    /// The files named for it, whether or not their download has ended.
    files: BTreeSet<String>,
    /// The playlists its own playlist lists.
    listed: BTreeSet<String>,
    /// How often it was cancelled. A write begun before the last time is void.
    cancelled: u64,
    /// Cancelled, and its playlist not asked for since.
    blocked: bool,
    /// Requests that are fetching something of it.
    running: usize,
}

/// One request that fetches, and may write, something of a video.
pub(crate) struct Writing {
    journal: Arc<Journal>,
    video: String,
    /// `Video::cancelled` at the start; `None` when it may not write at all.
    since: Option<u64>,
    /// The video is in use in the index while this request runs.
    held: Option<(Arc<Index>, String)>,
}

impl State {
    fn allows(&self, writing: &Writing) -> bool {
        let now = self.videos.get(&writing.video).map(|v| v.cancelled);
        writing.since.is_some() && writing.since == now
    }

    fn report(&mut self, video: &str, json: String) {
        self.reports.push((video.to_string(), json));
    }

    fn file_report(&mut self, video: &str, file: &str, bytes: u64, total: Option<u64>) {
        // Before the first playlist there is no video to list the file under.
        if video.is_empty() {
            return;
        }
        if let Some(index) = &self.index {
            index.register(
                video,
                &[NewFile {
                    name: file,
                    bytes,
                    total,
                }],
            );
            return;
        }
        let mut json = format!(
            "{{\"kind\":\"file\",\"owner\":{},\"file\":{},\"bytes\":{bytes}",
            quoted(video),
            quoted(file)
        );
        if let Some(total) = total {
            let _ = write!(json, ",\"total\":{total}");
        }
        json.push('}');
        self.report(video, json);
    }

    fn playlist_report(&mut self, video: &str, status: &str, bytes: Option<u64>) {
        if let (Some(index), Some(bytes)) = (&self.index, bytes) {
            // The playlist file is the video's first file, and serving it is a
            // use of the video.
            index.register(
                video,
                &[NewFile {
                    name: video,
                    bytes,
                    total: None,
                }],
            );
            index.access(video);
        }
        let mut json = format!(
            "{{\"kind\":\"playlist\",\"file\":{},\"status\":\"{status}\"",
            quoted(video)
        );
        if let Some(bytes) = bytes {
            let _ = write!(json, ",\"bytes\":{bytes}");
        }
        json.push('}');
        self.report(video, json);
    }
}

impl Journal {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// A request for the playlist cached as `name`. It lets the video be
    /// written again.
    pub(crate) fn playlist(self: &Arc<Self>, name: &str) -> Writing {
        let mut state = self.lock();
        let video = state.videos.entry(name.to_string()).or_default();
        video.blocked = false;
        video.running += 1;
        let since = Some(video.cancelled);
        let held = state.index.as_ref().map(|index| {
            index.mark(name);
            (Arc::clone(index), name.to_string())
        });
        Writing {
            journal: Arc::clone(self),
            video: name.to_string(),
            since,
            held,
        }
    }

    /// A download that is to become `file`.
    pub(crate) fn download(self: &Arc<Self>, file: &str) -> Writing {
        let mut state = self.lock();
        let name = state.current.clone();
        let video = state.videos.entry(name.clone()).or_default();
        video.running += 1;
        let since = (!video.blocked).then_some(video.cancelled);
        if since.is_some() {
            video.files.insert(file.to_string());
        }
        let held = state
            .index
            .as_ref()
            .filter(|_| !name.is_empty())
            .map(|index| {
                index.mark(&name);
                (Arc::clone(index), name.clone())
            });
        Writing {
            journal: Arc::clone(self),
            video: name,
            since,
            held,
        }
    }

    /// A file served from disk, which the index may not list yet.
    pub(crate) fn found(&self, file: &str, bytes: u64, total: Option<u64>) {
        let mut state = self.lock();
        // A file the index lists keeps its video; only a stranger is taken in.
        // A file that is a video of its own (an MP4) read from disk is a use.
        if let Some(index) = &state.index {
            if let Some(owner) = index.owner_of(file) {
                if owner == file {
                    index.access(&owner);
                }
                return;
            }
        }
        let name = state.current.clone();
        let video = state.videos.entry(name.clone()).or_default();
        if !video.blocked {
            video.files.insert(file.to_string());
            state.file_report(&name, file, bytes, total);
        }
    }

    /// Stops all writing for the video whose playlist file is `name`, with
    /// `listed` also for the playlists it lists; an empty `name` means every
    /// video. When this returns nothing more of them reaches the disk. Gives
    /// the files named for them, as a JSON array.
    pub fn cancel(&self, name: &str, listed: bool) -> String {
        array(
            self.cancel_names(name, listed)
                .iter()
                .map(|file| quoted(file)),
        )
    }

    /// As `cancel`, with the file names themselves.
    pub(crate) fn cancel_names(&self, name: &str, listed: bool) -> BTreeSet<String> {
        let mut state = self.lock();
        let mut videos = BTreeSet::new();
        if name.is_empty() {
            videos.extend(state.videos.keys().cloned());
        } else {
            let mut next = vec![name.to_string()];
            while let Some(name) = next.pop() {
                if videos.insert(name.clone()) && listed {
                    if let Some(video) = state.videos.get(&name) {
                        next.extend(video.listed.iter().cloned());
                    }
                }
            }
        }
        let mut files = BTreeSet::new();
        for name in &videos {
            let video = state.videos.entry(name.clone()).or_default();
            video.cancelled += 1;
            video.blocked = true;
            files.extend(video.files.iter().cloned());
        }
        state.reports.retain(|(video, _)| !videos.contains(video));
        files
    }

    /// Gives the reports of `index` to the poll, and registers what this
    /// journal sees written in it; `None` stops that.
    pub fn attach(&self, index: Option<Arc<Index>>) {
        self.lock().index = index;
    }

    /// The video stays in use until the value is dropped: for a file served
    /// from disk, the video that lists it, else the one served last.
    pub(crate) fn hold_file(self: &Arc<Self>, file: &str) -> Option<Hold> {
        let (index, owner) = {
            let state = self.lock();
            let index = Arc::clone(state.index.as_ref()?);
            let owner = index
                .owner_of(file)
                .unwrap_or_else(|| state.current.clone());
            (index, owner)
        };
        (!owner.is_empty()).then(|| index.hold(&owner))
    }

    /// The reports since the last call, and the videos something is being
    /// fetched for, as `{"port":…,"busy":[…],"reports":[…]}`.
    pub fn take(&self, port: u16) -> String {
        let mut state = self.lock();
        let running = |name: &str| state.videos.get(name).is_some_and(|v| v.running > 0);
        // A playlist that lists a busy one is busy too.
        let busy = state.videos.iter().filter(|(name, video)| {
            !name.is_empty() && (video.running > 0 || video.listed.iter().any(|n| running(n)))
        });
        let busy = array(busy.map(|(name, _)| quoted(name)));
        let mut reports: Vec<String> = std::mem::take(&mut state.reports)
            .into_iter()
            .map(|(_, json)| json)
            .collect();
        if let Some(index) = &state.index {
            reports.extend(index.take_reports());
        }
        let reports = array(reports.into_iter());
        let (request, batch) = state.index.as_ref().map_or_else(
            || (None, Vec::new()),
            |index| (index.take_eviction_request(), index.take_access_batch()),
        );
        let (events, lost) = log::take_events();
        // A member is there when it has something to say.
        let mut more = String::new();
        if let Some(request) = request {
            let _ = write!(more, ",\"evictionRequest\":{request}");
        }
        if !batch.is_empty() {
            let batch = array(
                batch
                    .iter()
                    .map(|(key, count)| format!("{{\"key\":{},\"count\":{count}}}", quoted(key))),
            );
            let _ = write!(more, ",\"accessBatch\":{batch}");
        }
        if !events.is_empty() || lost > 0 {
            let _ = write!(
                more,
                ",\"log\":{{\"events\":[{}],\"lost\":{lost}}}",
                events.join(",")
            );
        }
        format!("{{\"port\":{port},\"busy\":{busy},\"reports\":{reports}{more}}}")
    }
}

impl Writing {
    /// Runs `write`, which puts `file` in place, unless the video was cancelled
    /// since the start, and reports the file. `false` when nothing was written.
    pub fn keep(
        &self,
        file: &str,
        bytes: u64,
        total: Option<u64>,
        write: impl FnOnce() -> bool,
    ) -> bool {
        let mut state = self.journal.lock();
        let kept = state.allows(self) && write();
        if kept {
            state.file_report(&self.video, file, bytes, total);
        }
        kept
    }

    /// The origin's playlist is served; `store` writes it.
    pub fn fresh(&self, bytes: u64, store: impl FnOnce() -> bool) {
        let mut state = self.journal.lock();
        state.current.clone_from(&self.video);
        if !state.allows(self) {
            return;
        }
        let stored = store();
        if stored {
            let video = state.videos.entry(self.video.clone()).or_default();
            video.files.insert(self.video.clone());
        }
        state.playlist_report(&self.video, "MISS", stored.then_some(bytes));
    }

    /// The stored copy of the playlist is served.
    pub fn stale(&self, bytes: u64) {
        let mut state = self.journal.lock();
        state.current.clone_from(&self.video);
        if !state.allows(self) {
            return;
        }
        let video = state.videos.entry(self.video.clone()).or_default();
        video.files.insert(self.video.clone());
        state.playlist_report(&self.video, "STALE-FALLBACK", Some(bytes));
    }

    /// No playlist could be served.
    pub fn failed(&self) {
        let mut state = self.journal.lock();
        if state.allows(self) {
            state.playlist_report(&self.video, "MISS", None);
        }
    }

    /// The playlists that this playlist lists.
    pub fn lists(&self, names: Vec<String>) {
        let mut state = self.journal.lock();
        let video = state.videos.entry(self.video.clone()).or_default();
        video.listed.extend(names);
    }
}

impl Drop for Writing {
    fn drop(&mut self) {
        if let Some(video) = self.journal.lock().videos.get_mut(&self.video) {
            video.running = video.running.saturating_sub(1);
        }
        // After the journal is let go: the release may evict, which takes time.
        if let Some((index, owner)) = self.held.take() {
            index.release(&owner);
        }
    }
}

pub(crate) fn array(items: impl Iterator<Item = String>) -> String {
    format!("[{}]", items.collect::<Vec<_>>().join(","))
}

/// A JSON string.
pub(crate) fn quoted(text: &str) -> String {
    let mut json = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                json.push('\\');
                json.push(c);
            }
            c if c < ' ' => {
                let _ = write!(json, "\\u{:04x}", u32::from(c));
            }
            c => json.push(c),
        }
    }
    json.push('"');
    json
}
