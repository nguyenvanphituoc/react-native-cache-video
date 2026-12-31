//! The journal: what is written, what is cancelled and what the poll takes.

use std::collections::BTreeSet;
use std::fmt::Write;
use std::sync::{Arc, MutexGuard, PoisonError};

use super::{array, quoted, Journal, State, Writing};
use crate::model::index::{Hold, Index};
use crate::model::log_ring as log;

impl Journal {
    pub(super) fn lock(&self) -> MutexGuard<'_, State> {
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
        let (name, own) = state.owner(file);
        let video = state.videos.entry(name.clone()).or_default();
        video.running += 1;
        // Asking for an MP4 again lets it be written again.
        video.blocked &= !own;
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
        let (name, _) = state.owner(file);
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
