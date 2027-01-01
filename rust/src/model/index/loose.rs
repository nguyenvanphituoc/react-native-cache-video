//! The files nobody listed that the index holds: how a video takes them in, and
//! how it gives them up again.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use super::state::FileRec;
use super::Index;
use crate::model::policy::{self, cache_name};

/// Whether a playlist stored in `folder` lists files that look like videos of
/// their own (fragmented MP4): which of the files nobody listed are its segments
/// cannot be told from their names.
pub(super) fn lists_videos(folder: &Path) -> bool {
    let listing = fs::read_dir(folder).into_iter().flatten().flatten();
    listing
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".m3u8"))
        .filter_map(|entry| fs::read_to_string(entry.path()).ok())
        .any(|text| text.lines().any(line_lists_video))
}

fn line_lists_video(line: &str) -> bool {
    let line = line.trim();
    let listed = match line.split_once("URI=\"") {
        Some((tag, rest)) if tag.starts_with('#') => rest.split('"').next(),
        _ => (!line.starts_with('#')).then_some(line),
    };
    let path = listed.and_then(|address| address.split(['?', '#']).next());
    let extension = path.and_then(|path| path.rsplit_once('.'));
    extension.is_some_and(|(_, extension)| policy::FILES.contains(&extension))
}

impl Index {
    /// Whether `owner` is a file nobody listed, on its own.
    pub(crate) fn is_loose(&self, owner: &str) -> bool {
        let inner = self.lock();
        inner
            .entries
            .iter()
            .any(|entry| entry.loose && entry.key == owner)
    }

    /// Takes the files nobody listed among `names`, and their parts, into the
    /// video `owner`, whose playlist lists them. Playlists keep their own.
    pub(crate) fn adopt(&self, owner: &str, names: &HashSet<String>) {
        let mut inner = self.lock();
        let found: Vec<FileRec> = inner
            .entries
            .iter()
            .filter(|entry| entry.loose && entry.key != owner && !entry.key.ends_with(".m3u8"))
            .filter(|entry| names.contains(&cache_name::whole_of(&entry.key)))
            .flat_map(|entry| entry.files.clone())
            .collect();
        if found.is_empty() {
            return;
        }
        for file in found {
            inner.place(owner, file);
        }
        inner.evict(Some(owner));
        inner.save();
    }

    /// Takes the files `others` names out of the video `owner`: another video
    /// lists them too, so each is again one nobody listed.
    pub(crate) fn part_with(&self, owner: &str, others: impl Fn(&str) -> bool) {
        let mut inner = self.lock();
        let shared: Vec<FileRec> = inner
            .entries
            .iter()
            .filter(|entry| entry.key == owner)
            .flat_map(|entry| &entry.files)
            .filter(|file| file.name != owner && others(&file.name))
            .cloned()
            .collect();
        if shared.is_empty() {
            return;
        }
        for file in shared {
            let name = file.name.clone();
            inner.place(&name, file);
            if let Some(at) = inner.position(&name) {
                inner.entries[at].loose = true;
            }
        }
        inner.save();
    }
}
