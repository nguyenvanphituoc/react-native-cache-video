//! Taking in what the disk holds that the index does not: cached files nobody
//! lists and the JavaScript registry.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::time::{SystemTime, UNIX_EPOCH};

use super::json::{parse, Json};
use super::state::{Entry, FileRec, Inner};
use super::types::Notice;
use super::{base_name, valid_name, DATA_PREFIX, REGISTRY_FILE};

impl Inner {
    /// Drops what the disk no longer has, takes the sizes from the disk, gives
    /// every video a count and adopts the cached files nobody lists.
    pub(super) fn reconcile(&mut self, totals: &HashMap<String, u64>) {
        let folder = self.folder.clone();
        let mut known = HashSet::new();
        for entry in &mut self.entries {
            entry
                .files
                .retain_mut(|file| match fs::symlink_metadata(folder.join(&file.name)) {
                    Ok(about) if about.is_file() && about.len() > 0 => {
                        file.bytes = about.len();
                        known.insert(file.name.clone());
                        true
                    }
                    _ => false,
                });
        }
        self.entries.retain(|entry| !entry.files.is_empty());
        let keys: HashSet<String> = self.entries.iter().map(|e| e.key.clone()).collect();
        self.counts.retain(|(key, _)| keys.contains(key));
        let mut seen = HashSet::new();
        self.counts.retain(|(key, _)| seen.insert(key.clone()));
        for entry in &self.entries {
            if !seen.contains(&entry.key) {
                self.counts.push((entry.key.clone(), 0));
            }
        }
        // Cached files nobody lists: each is a video of its own, oldest first.
        let mut loose = Vec::new();
        if let Ok(listing) = fs::read_dir(&folder) {
            for item in listing.flatten() {
                let name = item.file_name().to_string_lossy().into_owned();
                if !name.starts_with(DATA_PREFIX) || !valid_name(&name) || known.contains(&name) {
                    continue;
                }
                let Ok(about) = fs::symlink_metadata(item.path()) else {
                    continue;
                };
                if about.is_file() && about.len() > 0 {
                    let modified = about.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    loose.push((modified, name, about.len()));
                }
            }
        }
        loose.sort();
        for (modified, name, bytes) in loose {
            let modified_ms = modified
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(0));
            let total = totals.get(&name).copied();
            self.entries.push(Entry {
                key: name.clone(),
                at: modified_ms,
                files: vec![FileRec {
                    name: name.clone(),
                    bytes,
                    total,
                }],
                loose: true,
            });
            self.counts.push((name, 0));
        }
        self.dirty = true;
    }

    /// The first start of a folder: carries the JavaScript registry over, if
    /// there is one. The old file is only read.
    pub(super) fn migrate(&mut self, notices: &mut Vec<Notice>, totals: &mut HashMap<String, u64>) {
        let Ok(bytes) = fs::read(self.folder.join(REGISTRY_FILE)) else {
            return;
        };
        let registry = String::from_utf8(bytes).ok().and_then(|text| parse(&text));
        let Some(registry) = registry else {
            self.notice(
                notices,
                "migration-skipped",
                "the JavaScript registry is not readable JSON; it is left as it is".to_string(),
            );
            return;
        };
        if registry.get("version").and_then(Json::as_u64) != Some(2) {
            self.notice(
                notices,
                "migration-skipped",
                "the JavaScript registry is not of version 2; it is left as it is".to_string(),
            );
            return;
        }
        let Some(listed) = registry.get("lruCachedLocalFiles").and_then(Json::as_arr) else {
            self.notice(
                notices,
                "migration-skipped",
                "the JavaScript registry has no entries list; it is left as it is".to_string(),
            );
            return;
        };
        let lengths: HashMap<String, u64> = registry
            .get("segmentTotalLengths")
            .map(|map| {
                map.members()
                    .filter_map(|(path, total)| Some((base_name(path)?, total.as_u64()?)))
                    .collect()
            })
            .unwrap_or_default();
        let mut owners: HashMap<String, String> = HashMap::new();
        for pair in listed {
            let Some([key, entry]) = pair.as_arr().map(Vec::as_slice) else {
                continue;
            };
            let Some(key) = key.as_str() else { continue };
            let (main, others, own_total) = match entry.get("kind").and_then(Json::as_str) {
                Some("media") => (
                    entry.get("path").and_then(Json::as_str),
                    Vec::new(),
                    entry.get("totalLength").and_then(Json::as_u64),
                ),
                Some("hls") => (
                    entry.get("playlistPath").and_then(Json::as_str),
                    entry
                        .get("segmentPaths")
                        .and_then(Json::as_arr)
                        .map(|paths| paths.iter().filter_map(Json::as_str).collect())
                        .unwrap_or_default(),
                    None,
                ),
                _ => continue,
            };
            let Some(owner) = main.and_then(base_name) else {
                continue;
            };
            if self.position(&owner).is_some() {
                continue;
            }
            let mut files: Vec<FileRec> = Vec::new();
            for path in main.into_iter().chain(others) {
                let Some(name) = base_name(path) else {
                    continue;
                };
                if files.iter().any(|file| file.name == name) {
                    continue;
                }
                let Ok(about) = fs::symlink_metadata(self.folder.join(&name)) else {
                    continue;
                };
                if about.is_file() && about.len() > 0 {
                    let total = lengths
                        .get(&name)
                        .copied()
                        .or_else(|| (name == owner).then_some(own_total).flatten());
                    files.push(FileRec {
                        name,
                        bytes: about.len(),
                        total,
                    });
                }
            }
            // An entry without its main file is of no use; its other files
            // are adopted below as videos of their own.
            if !files.iter().any(|file| file.name == owner) {
                continue;
            }
            owners.insert(key.to_string(), owner.clone());
            self.entries.push(Entry {
                key: owner,
                at: 0,
                files,
                loose: false,
            });
        }
        if let Some(bits) = registry.get("referenceBit") {
            for (key, count) in bits.members() {
                if let (Some(owner), Some(count)) = (owners.get(key), count.as_u64()) {
                    self.counts.push((owner.clone(), count));
                }
            }
        }
        for (name, total) in lengths {
            totals.insert(name, total);
        }
    }
}
