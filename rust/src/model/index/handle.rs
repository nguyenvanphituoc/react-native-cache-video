//! The index of one cache folder, as the rest of the core uses it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Instant;

use super::loose::lists_videos;
use super::state::{Entry, FileRec, Inner};
use super::types::{IndexError, NewFile, PolicyKind, Started};
use super::{valid_key, valid_name, ACCESS_WRITE_EVERY, MAX_EXACT, MAX_OPS};
use crate::model::download::save_total;
use crate::model::log_ring as log;
use crate::model::registry::quoted;

/// The index of one cache folder.
pub struct Index {
    inner: Mutex<Inner>,
}

/// A video in use until this is dropped: a request being answered. While it
/// lives the video is not evicted.
pub struct Hold {
    index: Arc<Index>,
    owner: String,
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.index.release(&self.owner);
    }
}

pub(super) fn limit_of(capacity: f64) -> Result<u64, IndexError> {
    if capacity.is_finite() && capacity >= 1.0 && capacity.fract() == 0.0 && capacity <= MAX_EXACT {
        Ok(capacity as u64)
    } else {
        Err(IndexError::BadLimit)
    }
}

impl Index {
    /// Opens the index of `folder`: reads it, or carries the JavaScript
    /// registry over once, or adopts the files by their names when the index
    /// is damaged; drops what the disk no longer has, removes the parts of
    /// stopped downloads, evicts what the limit does not allow and writes the
    /// index. Deletes nothing else. `capacity` is a number of videos for
    /// `Lfu` and bytes for `LfuSize`; `Free` ignores it.
    pub fn start(folder: &Path, kind: PolicyKind, capacity: f64) -> Result<Started, IndexError> {
        let capacity = match kind {
            PolicyKind::Free => 0,
            _ => limit_of(capacity)?,
        };
        if folder.as_os_str().is_empty() || fs::create_dir_all(folder).is_err() {
            return Err(IndexError::Unwritable);
        }
        let mut inner = Inner {
            folder: folder.to_path_buf(),
            kind,
            capacity,
            entries: Vec::new(),
            counts: Vec::new(),
            using: HashMap::new(),
            reports: Vec::new(),
            dirty: false,
            last_write: Instant::now(),
            write_failed: false,
            eviction: None,
            kept: HashSet::new(),
            videos_are_parts: lists_videos(folder),
            pending: None,
            expired: Vec::new(),
            acting: None,
            batch: BTreeMap::new(),
            ops: Vec::new(),
            base: None,
            snapshot_len: 0,
            journal_len: 0,
            written: 0,
            me: Weak::new(),
        };
        let mut notices = Vec::new();
        let mut totals = HashMap::new();
        inner.load(&mut notices, &mut totals)?;
        inner.reconcile(&totals);
        for file in inner.entries.iter().flat_map(|entry| &entry.files) {
            if let Some(total) = file.total {
                save_total(folder.join(&file.name), total);
            }
        }
        if !inner.snapshot() {
            return Err(IndexError::Unwritable);
        }
        if inner.evict(None) {
            inner.save();
        }
        for notice in &notices {
            inner.reports.push(notice.json());
            log::write(
                "warn",
                "index_notice",
                &format!(",\"code\":\"{}\"", notice.code),
            );
        }
        Ok(Started {
            index: Arc::new_cyclic(|me| {
                inner.me = me.clone();
                Self {
                    inner: Mutex::new(inner),
                }
            }),
            notices,
        })
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Registers files of the video `owner`, as a download that JavaScript
    /// verified or the core wrote. A file is refused when its name is not one
    /// of a cached file, when it is outside the folder or has `..`, does not
    /// exist, or has no bytes. A file already indexed is not added twice; one
    /// that belonged to another video moves to this one. The limit is applied
    /// afterwards, sparing `owner`. Returns how many files are indexed.
    pub fn register(&self, owner: &str, files: &[NewFile<'_>]) -> usize {
        if !valid_key(owner) {
            return 0;
        }
        let mut inner = self.lock();
        let valid: Vec<FileRec> = files
            .iter()
            .filter(|file| file.bytes > 0)
            .filter_map(|file| {
                let (name, bytes) = inner.checked(file.name)?;
                Some(FileRec {
                    name,
                    bytes,
                    total: file.total,
                })
            })
            .collect();
        if valid.is_empty() {
            return 0;
        }
        let count = valid.len();
        for file in valid {
            inner.place(owner, file);
        }
        inner.evict(Some(owner));
        inner.save();
        count
    }

    /// A read of the video: counts it, makes it the newest and applies the
    /// limit, sparing it. `false` when it is not indexed.
    pub fn access(&self, owner: &str) -> bool {
        let mut inner = self.lock();
        if !inner.touch(owner) {
            return false;
        }
        inner
            .ops
            .push(format!("{{\"o\":\"a\",\"k\":{}}}", quoted(owner)));
        inner.dirty = true;
        if inner.evict(Some(owner))
            || inner.ops.len() >= MAX_OPS
            || inner.last_write.elapsed() >= ACCESS_WRITE_EVERY
        {
            inner.save();
        }
        true
    }

    /// Marks the video as in use, once more. Pair with `release`.
    pub fn mark(&self, owner: &str) {
        if valid_key(owner) {
            *self.lock().using.entry(owner.to_string()).or_insert(0) += 1;
        }
    }

    /// Ends one `mark`. When the video is free again, the limit is applied
    /// anew: a total that stayed over because of it comes down now.
    pub fn release(&self, owner: &str) {
        let mut inner = self.lock();
        if let Some(count) = inner.using.get_mut(owner) {
            *count -= 1;
            if *count == 0 {
                inner.using.remove(owner);
            }
        }
        if inner.evict(None) {
            inner.save();
        }
    }

    /// `mark`, until the value is dropped.
    pub fn hold(self: &Arc<Self>, owner: &str) -> Hold {
        self.mark(owner);
        Hold {
            index: Arc::clone(self),
            owner: owner.to_string(),
        }
    }

    /// The video that owns the file called `name`.
    pub fn owner_of(&self, name: &str) -> Option<String> {
        let inner = self.lock();
        inner
            .entries
            .iter()
            .find(|entry| entry.files.iter().any(|file| file.name == name))
            .map(|entry| entry.key.clone())
    }

    /// Takes the video out of the index and deletes its files, and the files
    /// in `extra` (names of files that were being written for it). Returns the
    /// names that were removed from disk. Not an eviction: nothing is
    /// reported.
    pub fn remove(&self, owner: &str, extra: &[String]) -> Vec<String> {
        let mut inner = self.lock();
        let mut names = Vec::new();
        if let Some(entry) = inner.drop_entry(owner) {
            names.extend(entry.files.into_iter().map(|file| file.name));
        }
        for name in extra {
            if valid_name(name) && !names.contains(name) {
                names.push(name.clone());
            }
        }
        let removed = inner.delete(&names);
        inner.save();
        removed
    }

    /// Empties the index and deletes every file it lists, and the files in
    /// `extra`. Returns the names removed from disk.
    pub fn clear(&self, extra: &[String]) -> Vec<String> {
        let mut inner = self.lock();
        let mut names: Vec<String> = inner
            .entries
            .drain(..)
            .flat_map(|entry| entry.files)
            .map(|file| file.name)
            .collect();
        inner.counts.clear();
        inner.ops.push("{\"o\":\"c\"}".to_string());
        inner.dirty = true;
        let known: HashSet<String> = names.iter().cloned().collect();
        for name in extra {
            if valid_name(name) && !known.contains(name) {
                names.push(name.clone());
            }
        }
        let removed = inner.delete(&names);
        inner.save();
        removed
    }

    /// Changes the capacity: a whole number above zero. A refused value leaves
    /// the old one. Applies the limit at once.
    pub fn set_limit(&self, capacity: f64) -> Result<(), IndexError> {
        let mut inner = self.lock();
        if inner.kind == PolicyKind::Free {
            return Ok(());
        }
        inner.capacity = limit_of(capacity)?;
        inner.evict(None);
        inner.save();
        Ok(())
    }

    /// The reports waiting for the poll: evictions and notices, as JSON.
    pub fn take_reports(&self) -> Vec<String> {
        std::mem::take(&mut self.lock().reports)
    }

    /// The reads of each video since the last call, as `(key, count)`, and
    /// forgets them. Reads not taken add up; none is lost, and the ones not
    /// taken when the core stops are in the index file.
    pub fn take_access_batch(&self) -> Vec<(String, u64)> {
        let mut inner = self.lock();
        if inner.batch.is_empty() {
            return Vec::new();
        }
        inner.ops.push("{\"o\":\"t\"}".to_string());
        inner.dirty = true;
        std::mem::take(&mut inner.batch).into_iter().collect()
    }

    /// Every cached video as a JSON array of
    /// `{"key","size","files","count","lastAccess","loose"}`, the one used
    /// longest ago first, all of it under one lock: a write is in the list or
    /// not, never half.
    pub fn dump(&self) -> String {
        let inner = self.lock();
        let counts: HashMap<&str, u64> = inner
            .counts
            .iter()
            .map(|(key, count)| (key.as_str(), *count))
            .collect();
        let mut text = String::from("[");
        for (at, entry) in inner.entries.iter().enumerate() {
            if at > 0 {
                text.push(',');
            }
            let _ = write!(
                text,
                "{{\"key\":{},\"size\":{},\"files\":{},\"count\":{},\"lastAccess\":{},\"loose\":{}}}",
                quoted(&entry.key),
                entry.bytes(),
                entry.files.len(),
                counts.get(entry.key.as_str()).copied().unwrap_or(0),
                entry.at,
                entry.loose
            );
        }
        text.push(']');
        text
    }

    /// Bytes written to the index file and its journal since start.
    pub fn written_bytes(&self) -> u64 {
        self.lock().written
    }

    /// The video keys, the one used longest ago first.
    pub fn keys(&self) -> Vec<String> {
        self.lock()
            .entries
            .iter()
            .map(|entry| entry.key.clone())
            .collect()
    }

    /// `{"policy":…,"capacity":…,"entries":…,"files":…,"bytes":…}`
    pub fn status(&self) -> String {
        let inner = self.lock();
        let files: usize = inner.entries.iter().map(|entry| entry.files.len()).sum();
        let bytes: u64 = inner.entries.iter().map(Entry::bytes).sum();
        format!(
            "{{\"policy\":\"{}\",\"capacity\":{},\"entries\":{},\"files\":{files},\"bytes\":{bytes}}}",
            inner.kind.name(),
            inner.capacity,
            inner.entries.len()
        )
    }

    /// Writes the index now, whatever changed.
    pub fn flush(&self) {
        self.lock().save();
    }
}

impl Drop for Index {
    fn drop(&mut self) {
        let inner = self.inner.get_mut().unwrap_or_else(PoisonError::into_inner);
        if inner.dirty {
            inner.save();
        }
    }
}
