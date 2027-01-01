//! What the index holds in memory, and the changes made to it.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Weak;
use std::time::{Duration, Instant};

use super::types::{Notice, PolicyKind};
use super::{now_ms, valid_name, Index, NOTICES, REMEMBERED_EXPIRED};
use crate::model::download::{forget_total, save_total};
use crate::model::registry::quoted;

#[derive(Clone)]
pub(super) struct FileRec {
    pub(super) name: String,
    pub(super) bytes: u64,
    pub(super) total: Option<u64>,
}

pub(super) struct Entry {
    pub(super) key: String,
    /// When the video was last read or added, in milliseconds since 1970.
    pub(super) at: u64,
    pub(super) files: Vec<FileRec>,
    /// A file adopted at start that nobody listed, until it is read or a video
    /// takes it in. A limit that counts it evicts it first: a size limit counts
    /// all of them, a count limit those that are a video by themselves. Written
    /// as `"loose":true`; an older index has none.
    pub(super) loose: bool,
}

impl Entry {
    pub(super) fn bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

pub(super) struct Inner {
    pub(super) folder: PathBuf,
    pub(super) kind: PolicyKind,
    pub(super) capacity: u64,
    /// Oldest use first, as JavaScript's `Map` keeps them.
    pub(super) entries: Vec<Entry>,
    /// JavaScript's `referenceBit`, in its order. Always one per entry.
    pub(super) counts: Vec<(String, u64)>,
    pub(super) using: HashMap<String, usize>,
    pub(super) reports: Vec<String>,
    pub(super) dirty: bool,
    pub(super) last_write: Instant,
    pub(super) write_failed: bool,
    /// Set when the developer's policy picks the victims: how long it has.
    pub(super) eviction: Option<Duration>,
    /// Videos the app asked to keep: never a candidate, never deleted by a
    /// reply or by the built-in policy.
    pub(super) kept: HashSet<String>,
    /// A playlist here lists `.mp4`-like segments: none of those nobody listed
    /// is taken for a video.
    pub(super) videos_are_parts: bool,
    /// The one eviction request waiting for an answer.
    pub(super) pending: Option<Pending>,
    /// Requests that ran out of time, newest last.
    pub(super) expired: Vec<u64>,
    /// The request being acted on, named in the log lines it causes.
    pub(super) acting: Option<u64>,
    /// Reads of each video since the app last took them.
    pub(super) batch: BTreeMap<String, u64>,
    /// Changes not yet in the journal or the index file.
    pub(super) ops: Vec<String>,
    /// The hash of the index file the journal belongs to.
    pub(super) base: Option<u64>,
    pub(super) snapshot_len: u64,
    pub(super) journal_len: u64,
    /// Bytes written to the index file and the journal since start.
    pub(super) written: u64,
    pub(super) me: Weak<Index>,
}

pub(super) struct Candidate {
    pub(super) key: String,
    pub(super) bytes: u64,
    pub(super) count: u64,
    pub(super) at: u64,
}

/// What the developer's policy is asked.
pub(super) struct Pending {
    pub(super) id: u64,
    /// The video just read or added, which may not go.
    pub(super) spared: Option<String>,
    pub(super) candidates: Vec<Candidate>,
    pub(super) protected: Vec<String>,
    pub(super) policy: &'static str,
    pub(super) capacity: u64,
    pub(super) entries: usize,
    pub(super) bytes: u64,
    pub(super) delivered: bool,
}

impl Inner {
    pub(super) fn position(&self, key: &str) -> Option<usize> {
        self.entries.iter().position(|entry| entry.key == key)
    }

    pub(super) fn notice(&mut self, notices: &mut Vec<Notice>, code: &'static str, detail: String) {
        notices.push(Notice {
            id: NOTICES.fetch_add(1, Ordering::Relaxed),
            code,
            detail,
        });
    }

    /// The name and size of a file that may be registered.
    pub(super) fn checked(&self, given: &str) -> Option<(String, u64)> {
        let path = Path::new(given);
        let name = if path.is_absolute() {
            if path.components().any(|part| part == Component::ParentDir) {
                return None;
            }
            if path.parent() != Some(self.folder.as_path()) {
                return None;
            }
            path.file_name()?.to_str()?
        } else {
            given
        };
        if !valid_name(name) {
            return None;
        }
        let about = fs::symlink_metadata(self.folder.join(name)).ok()?;
        (about.is_file() && about.len() > 0).then(|| (name.to_string(), about.len()))
    }

    /// Puts `file` in the video `owner`, making the video if it is new.
    pub(super) fn place(&mut self, owner: &str, file: FileRec) {
        // A file has one owner.
        let mut emptied = Vec::new();
        for entry in &mut self.entries {
            if entry.key != owner {
                entry.files.retain(|have| have.name != file.name);
                if entry.files.is_empty() {
                    emptied.push(entry.key.clone());
                }
            }
        }
        for key in emptied {
            self.entries.retain(|entry| entry.key != key);
            self.counts.retain(|(have, _)| *have != key);
        }
        if let Some(total) = file.total {
            save_total(self.folder.join(&file.name), total);
        }
        let at = match self.position(owner) {
            Some(at) => at,
            None => {
                self.entries.push(Entry {
                    key: owner.to_string(),
                    at: now_ms(),
                    files: Vec::new(),
                    loose: false,
                });
                // a new key is "not counted yet"
                self.counts.push((owner.to_string(), 0));
                self.entries.len() - 1
            }
        };
        // A video the app registered is a counted one.
        self.entries[at].loose = false;
        let mut op = format!(
            "{{\"o\":\"p\",\"k\":{},\"n\":{},\"b\":{}",
            quoted(owner),
            quoted(&file.name),
            file.bytes
        );
        if let Some(total) = file.total {
            let _ = write!(op, ",\"t\":{total}");
        }
        op.push('}');
        self.ops.push(op);
        let files = &mut self.entries[at].files;
        match files.iter_mut().find(|have| have.name == file.name) {
            Some(have) => {
                have.bytes = file.bytes;
                have.total = file.total.or(have.total);
            }
            None => files.push(file),
        }
        self.dirty = true;
    }

    /// A read of `owner`: newest, counted, and in the batch for the app. The
    /// same on replay of the journal.
    pub(super) fn touch(&mut self, owner: &str) -> bool {
        let Some(at) = self.position(owner) else {
            return false;
        };
        let mut entry = self.entries.remove(at);
        entry.at = now_ms();
        // A video that is read is one the app has.
        entry.loose = false;
        self.entries.push(entry);
        match self.counts.iter_mut().find(|(key, _)| key == owner) {
            Some((_, count)) => *count += 1,
            None => self.counts.push((owner.to_string(), 0)),
        }
        *self.batch.entry(owner.to_string()).or_insert(0) += 1;
        true
    }

    /// Takes the video out of the index, not off the disk.
    pub(super) fn drop_entry(&mut self, key: &str) -> Option<Entry> {
        let at = self.position(key)?;
        let entry = self.entries.remove(at);
        self.counts.retain(|(have, _)| have != key);
        self.ops
            .push(format!("{{\"o\":\"d\",\"k\":{}}}", quoted(key)));
        self.dirty = true;
        Some(entry)
    }

    pub(super) fn remember_expired(&mut self, id: u64) {
        self.expired.push(id);
        if self.expired.len() > REMEMBERED_EXPIRED {
            self.expired.remove(0);
        }
    }

    /// Deletes the named files from disk; the names of those that are gone.
    pub(super) fn delete(&mut self, names: &[String]) -> Vec<String> {
        let mut removed = Vec::new();
        for name in names {
            let path = self.folder.join(name);
            forget_total(&path);
            if fs::remove_file(&path).is_ok() {
                removed.push(name.clone());
            }
        }
        removed
    }
}
