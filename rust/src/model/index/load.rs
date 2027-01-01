//! Reading the index back from its file and its journal.

use std::collections::HashMap;
use std::fs;
use std::path::Path;

use super::json::{parse, Json};
use super::state::{Entry, FileRec, Inner};
use super::types::{IndexError, Notice};
use super::{
    fnv, valid_key, valid_name, DAMAGED, DATA_PREFIX, INDEX_FILE, INDEX_TEMP, JOURNAL_FILE,
    PART_SUFFIX, VERSION,
};
use crate::model::download::forget_total;

/// Deletes every file of the cache in `folder`, and the index, without reading
/// it: what `clear` can still do when no index could be written. The names of
/// the cached files that are gone.
pub(crate) fn empty(folder: &Path) -> Vec<String> {
    let mut removed = Vec::new();
    for item in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with(DATA_PREFIX) && fs::remove_file(item.path()).is_ok() {
            forget_total(&item.path());
            removed.push(name);
        }
    }
    for name in [INDEX_FILE, JOURNAL_FILE] {
        let _ = fs::remove_file(folder.join(name));
    }
    removed
}

impl Inner {
    /// Reads the index of the folder into `self`, or migrates, or adopts.
    /// `totals` gets the lengths of whole resources that the old registry held.
    pub(super) fn load(
        &mut self,
        notices: &mut Vec<Notice>,
        totals: &mut HashMap<String, u64>,
    ) -> Result<(), IndexError> {
        // What a killed write left; the index file itself is still whole.
        let _ = fs::remove_file(self.folder.join(INDEX_TEMP));
        self.remove_parts();
        let path = self.folder.join(INDEX_FILE);
        let journal = fs::read_to_string(self.folder.join(JOURNAL_FILE)).unwrap_or_default();
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                self.migrate(notices, totals);
                return Ok(());
            }
            Err(_) => return self.damaged(notices, "index-damaged", "the index cannot be read"),
        };
        if bytes.is_empty() {
            self.notice(
                notices,
                "index-empty",
                "the index file was empty; the files are adopted by their names".to_string(),
            );
            return Ok(());
        }
        let hash = fnv(&bytes);
        let parsed = String::from_utf8(bytes).ok().and_then(|text| parse(&text));
        let Some(json) = parsed else {
            return self.damaged(notices, "index-damaged", "the index is not readable JSON");
        };
        if json.get("version").and_then(Json::as_u64) != Some(VERSION) {
            return self.damaged(
                notices,
                "index-unknown-version",
                "the index is of a version this core does not know",
            );
        }
        if !self.adopt_index(&json) {
            return self.damaged(notices, "index-damaged", "the index is not well formed");
        }
        self.replay(&journal, hash);
        if self.entries.is_empty() {
            self.notice(
                notices,
                "index-empty",
                "the index lists no video".to_string(),
            );
        }
        Ok(())
    }

    /// Keeps the damaged index under a new name beside the new one.
    pub(super) fn damaged(
        &mut self,
        notices: &mut Vec<Notice>,
        code: &'static str,
        why: &str,
    ) -> Result<(), IndexError> {
        let from = self.folder.join(INDEX_FILE);
        let mut kept = None;
        for number in 1..10_000 {
            let name = format!("{DAMAGED}{number}");
            let to = self.folder.join(&name);
            if !to.exists() {
                if fs::rename(&from, &to).is_err() {
                    return Err(IndexError::Unwritable);
                }
                kept = Some(name);
                break;
            }
        }
        let Some(kept) = kept else {
            return Err(IndexError::Unwritable);
        };
        self.entries.clear();
        self.counts.clear();
        self.notice(
            notices,
            code,
            format!("{why}; kept as {kept}, the cached files are adopted by their names"),
        );
        Ok(())
    }

    /// Applies the changes the journal holds, when it belongs to the index file
    /// read (`base` is that file's hash). A line that cannot be read, such as the
    /// last one of a write that was killed, ends the replay.
    pub(super) fn replay(&mut self, journal: &str, base: u64) {
        let mut lines = journal.lines();
        let header = lines.next().and_then(parse);
        let named = header
            .as_ref()
            .and_then(|h| h.get("base"))
            .and_then(Json::as_str);
        if named != Some(format!("{base:016x}").as_str()) {
            return;
        }
        for line in lines {
            let Some(op) = parse(line) else {
                return;
            };
            let key = op.get("k").and_then(Json::as_str).unwrap_or("");
            match op.get("o").and_then(Json::as_str) {
                Some("p") => {
                    let (Some(name), Some(bytes)) = (
                        op.get("n").and_then(Json::as_str),
                        op.get("b").and_then(Json::as_u64),
                    ) else {
                        return;
                    };
                    let file = FileRec {
                        name: name.to_string(),
                        bytes,
                        total: op.get("t").and_then(Json::as_u64),
                    };
                    self.place(key, file);
                }
                Some("d") => {
                    self.drop_entry(key);
                }
                Some("a") => {
                    self.touch(key);
                }
                Some("c") => {
                    self.entries.clear();
                    self.counts.clear();
                }
                Some("t") => self.batch.clear(),
                _ => return,
            }
        }
        // What was replayed is in the next index file, written at start.
        self.ops.clear();
    }

    pub(super) fn remove_parts(&self) {
        if let Ok(listing) = fs::read_dir(&self.folder) {
            for item in listing.flatten() {
                if item.file_name().to_string_lossy().ends_with(PART_SUFFIX) {
                    let _ = fs::remove_file(item.path());
                }
            }
        }
    }

    /// Fills `self` from a parsed index; `false` when it is not well formed.
    pub(super) fn adopt_index(&mut self, json: &Json) -> bool {
        let (Some(entries), Some(counts)) = (
            json.get("entries").and_then(Json::as_arr),
            json.get("counts").and_then(Json::as_arr),
        ) else {
            return false;
        };
        let mut parsed = Vec::new();
        for entry in entries {
            let (Some(key), Some(files)) = (
                entry.get("key").and_then(Json::as_str),
                entry.get("files").and_then(Json::as_arr),
            ) else {
                return false;
            };
            let mut list = Vec::new();
            for file in files {
                let (Some(name), Some(bytes)) = (
                    file.get("name").and_then(Json::as_str),
                    file.get("bytes").and_then(Json::as_u64),
                ) else {
                    return false;
                };
                let total = match file.get("total") {
                    None | Some(Json::Null) => None,
                    Some(total) => match total.as_u64() {
                        Some(total) => Some(total),
                        None => return false,
                    },
                };
                if !valid_key(key) || !valid_name(name) {
                    return false;
                }
                list.push(FileRec {
                    name: name.to_string(),
                    bytes,
                    total,
                });
            }
            parsed.push(Entry {
                key: key.to_string(),
                at: entry.get("at").and_then(Json::as_u64).unwrap_or(0),
                files: list,
                loose: matches!(entry.get("loose"), Some(Json::Bool(true))),
            });
        }
        let mut parsed_counts = Vec::new();
        for pair in counts {
            let Some([key, count]) = pair.as_arr().map(Vec::as_slice) else {
                return false;
            };
            let (Some(key), Some(count)) = (key.as_str(), count.as_u64()) else {
                return false;
            };
            parsed_counts.push((key.to_string(), count));
        }
        self.batch.clear();
        for pair in json
            .get("pending")
            .and_then(Json::as_arr)
            .into_iter()
            .flatten()
        {
            if let Some([key, count]) = pair.as_arr().map(Vec::as_slice) {
                if let (Some(key), Some(count)) = (key.as_str(), count.as_u64()) {
                    *self.batch.entry(key.to_string()).or_insert(0) += count;
                }
            }
        }
        self.entries = parsed;
        self.counts = parsed_counts;
        true
    }
}
