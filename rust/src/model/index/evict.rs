//! Which videos go when the cache is over its limit.

use std::collections::HashSet;
use std::fs;

use super::state::{Entry, Inner};
use super::types::PolicyKind;
use super::{CANDIDATES, KEEP_AT_LEAST, PART_SUFFIX};
use crate::model::log_ring as log;
use crate::model::policy::{self, cache_name};
use crate::model::registry::{array, quoted};

impl Inner {
    /// Whether the cache is over the limit of its policy.
    pub(super) fn over_limit(&self) -> bool {
        match self.kind {
            PolicyKind::Free => false,
            PolicyKind::Lfu => self.videos() as u64 > self.capacity,
            PolicyKind::LfuSize => {
                self.entries.len() > KEEP_AT_LEAST
                    && self.entries.iter().map(Entry::bytes).sum::<u64>() > self.capacity
            }
        }
    }

    /// The owners that may not go: in use, or with a download in progress.
    pub(super) fn protected(&self) -> HashSet<String> {
        let mut protected: HashSet<String> = self.using.keys().cloned().collect();
        protected.extend(self.kept.iter().cloned());
        let mut parts = HashSet::new();
        if let Ok(listing) = fs::read_dir(&self.folder) {
            for item in listing.flatten() {
                let name = item.file_name().to_string_lossy().into_owned();
                if let Some(stem) = name.strip_suffix(PART_SUFFIX) {
                    // `<file>.<number>.core.part`
                    let file = stem.rsplit_once('.').map_or(stem, |(file, _)| file);
                    parts.insert(file.to_string());
                }
            }
        }
        if !parts.is_empty() {
            for entry in &self.entries {
                if entry.files.iter().any(|file| parts.contains(&file.name)) {
                    protected.insert(entry.key.clone());
                }
            }
        }
        protected
    }

    /// Whether the file called `name` is a video, or a part of one, by itself.
    fn on_its_own(&self, name: &str) -> bool {
        !self.videos_are_parts
            && name
                .rsplit_once('.')
                .is_some_and(|(_, extension)| policy::FILES.contains(&extension))
    }

    /// The videos a count limit counts: the listed ones, and the files nobody
    /// listed that are a video on their own. A playlist or a segment nobody
    /// listed is a part of an HLS video, and does not count until the video is
    /// read and takes it in: counting each would take such a video apart.
    fn videos(&self) -> usize {
        let listed = self.entries.iter().filter(|entry| !entry.loose).count();
        let alone: HashSet<String> = self
            .entries
            .iter()
            .filter(|entry| entry.loose && self.on_its_own(&entry.key))
            .map(|entry| cache_name::whole_of(&entry.key))
            .collect();
        listed + alone.len()
    }

    /// The files nobody listed that a count limit leaves alone.
    pub(super) fn uncounted(&self) -> HashSet<String> {
        self.entries
            .iter()
            .filter(|entry| entry.loose && !self.on_its_own(&entry.key))
            .map(|entry| entry.key.clone())
            .collect()
    }

    /// First the files nobody listed, the oldest first. Then as JavaScript's
    /// `findVictim` / `findLFUKey`: the counted entry used least,
    /// the first of a tie in the order the counts were made; when nothing is
    /// counted (a count of 0 is "not counted yet"), the oldest by use.
    pub(super) fn pick(&self, skip: impl Fn(&str) -> bool) -> Option<String> {
        let loose = self.entries.iter().filter(|entry| entry.loose);
        if let Some(entry) = loose.map(|entry| &entry.key).find(|key| !skip(key)) {
            return Some(entry.clone());
        }
        let mut least = u64::MAX;
        let mut chosen: Option<&str> = None;
        for (key, count) in &self.counts {
            if self.position(key).is_some() && *count != 0 && *count < least && !skip(key) {
                least = *count;
                chosen = Some(key);
            }
        }
        chosen
            .or_else(|| {
                self.entries
                    .iter()
                    .map(|entry| entry.key.as_str())
                    .find(|key| !skip(key))
            })
            .map(String::from)
    }

    /// Applies the limit. `spared` is the video just read or added, which
    /// never goes in this pass. With the developer's policy on, a request is
    /// sent instead and nothing goes now. `true` when something was evicted.
    pub(super) fn evict(&mut self, spared: Option<&str>) -> bool {
        if self.kind == PolicyKind::Free || !self.over_limit() {
            return false;
        }
        if !self.entries.is_empty()
            && self
                .entries
                .iter()
                .all(|entry| self.kept.contains(&entry.key))
        {
            log::write(
                "warn",
                "eviction_all_protected",
                &format!(",\"entries\":{}", self.entries.len()),
            );
            return false;
        }
        if let Some(timeout) = self.eviction {
            self.ask(spared, timeout);
            return false;
        }
        self.evict_builtin(spared)
    }

    /// The built-in policy: the same victims as JavaScript's.
    pub(super) fn evict_builtin(&mut self, spared: Option<&str>) -> bool {
        if self.kind == PolicyKind::Free {
            return false;
        }
        let protected = self.protected();
        let mut evicted = false;
        if self.kind == PolicyKind::Lfu {
            let unfit = self.uncounted();
            while self.videos() as u64 > self.capacity {
                let skip = |key: &str| {
                    Some(key) == spared || protected.contains(key) || unfit.contains(key)
                };
                let Some(victim) = self.pick(skip) else {
                    break;
                };
                self.evict_one(&victim);
                evicted = true;
            }
            return evicted;
        }
        let mut total: u64 = self.entries.iter().map(Entry::bytes).sum();
        let mut passed = HashSet::new();
        // As in JavaScript, a pass gives up after ten videos that may not go;
        // those that go are not counted, so it ends within the limit.
        while total > self.capacity {
            if self.entries.len() <= KEEP_AT_LEAST || passed.len() >= CANDIDATES {
                break;
            }
            let skip = |key: &str| Some(key) == spared || passed.contains(key);
            let Some(victim) = self.pick(skip) else {
                break;
            };
            if protected.contains(&victim) {
                passed.insert(victim);
                continue;
            }
            total = total.saturating_sub(self.evict_one(&victim));
            evicted = true;
        }
        evicted
    }

    /// Removes one video and its files, and queues the report. The bytes freed
    /// from the disk: a file that was already gone frees none and is reported.
    pub(super) fn evict_one(&mut self, key: &str) -> u64 {
        let Some(entry) = self.drop_entry(key) else {
            return 0;
        };
        let bytes = entry.bytes();
        let names: Vec<String> = entry.files.iter().map(|file| file.name.clone()).collect();
        let removed: HashSet<String> = self.delete(&names).into_iter().collect();
        let mut freed = 0;
        for file in &entry.files {
            if removed.contains(&file.name) {
                freed += file.bytes;
            } else {
                self.reports.push(format!(
                    "{{\"kind\":\"file_missing\",\"owner\":{},\"file\":{}}}",
                    quoted(key),
                    quoted(&file.name)
                ));
                log::write(
                    "warn",
                    "eviction_file_missing",
                    &format!(",\"key\":{},\"file\":{}", quoted(key), quoted(&file.name)),
                );
            }
        }
        self.reports.push(format!(
            "{{\"kind\":\"evicted\",\"owner\":{},\"files\":{},\"bytes\":{bytes}}}",
            quoted(key),
            array(names.iter().map(|name| quoted(name)))
        ));
        let by = self
            .acting
            .map_or_else(String::new, |id| format!(",\"requestId\":{id}"));
        log::write(
            "info",
            "eviction",
            &format!(",\"key\":{},\"bytes\":{bytes}{by}", quoted(key)),
        );
        freed
    }
}
