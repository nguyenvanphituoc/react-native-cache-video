//! What the core tells the app's cache index about the files it writes, and
//! what the app tells the core to stop writing. The index itself stays in the
//! app: it takes the reports, and before it deletes a video it cancels it here,
//! after which nothing more of that video is written until its playlist is
//! asked for again.
//!
//! A video is known by the name of its playlist file, an MP4 by its own. A file
//! belongs to the playlist that lists it; one no playlist lists is its own
//! video when it is an MP4, else it belongs to the playlist served last, as in
//! the JavaScript proxy.

use std::collections::{BTreeSet, HashMap};
use std::fmt::Write;
use std::sync::{Arc, Mutex};

use crate::model::index::{Index, NewFile};
use crate::model::policy::{self, cache_name};

mod journal;
mod json;
mod writing;

pub(crate) use json::{array, quoted};

#[derive(Default)]
pub struct Journal(Mutex<State>);

#[derive(Default)]
struct State {
    videos: HashMap<String, Video>,
    /// The playlist served last; empty before the first one.
    current: String,
    /// The video of each file a served playlist listed.
    owners: HashMap<String, String>,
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

    /// The video `file` belongs to, and whether it is a video of its own.
    fn owner(&self, file: &str) -> (String, bool) {
        let whole = cache_name::whole_of(file);
        if let Some(video) = self.owners.get(&whole) {
            return (video.clone(), false);
        }
        let extension = cache_name::extension(&whole).to_ascii_lowercase();
        match policy::FILES.contains(&extension.as_str()) {
            true => (whole, true),
            false => (self.current.clone(), false),
        }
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
