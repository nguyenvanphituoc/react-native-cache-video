//! Writing the index to its file and its journal.

use std::fmt::Write as _;
use std::fs;
use std::io::Write as _;
use std::sync::atomic::Ordering;
use std::time::Instant;

use super::state::Inner;
use super::types::Notice;
use super::{fnv, INDEX_FILE, INDEX_TEMP, JOURNAL_FILE, NOTICES, VERSION, WHOLE_UNTIL};
use crate::model::registry::quoted;

impl Inner {
    pub(super) fn serialize(&self) -> String {
        let mut text = format!("{{\"version\":{VERSION},\"migrated\":true,\"entries\":[");
        for (at, entry) in self.entries.iter().enumerate() {
            if at > 0 {
                text.push(',');
            }
            let _ = write!(text, "{{\"key\":{},\"files\":[", quoted(&entry.key));
            for (nth, file) in entry.files.iter().enumerate() {
                if nth > 0 {
                    text.push(',');
                }
                let _ = write!(
                    text,
                    "{{\"name\":{},\"bytes\":{}",
                    quoted(&file.name),
                    file.bytes
                );
                if let Some(total) = file.total {
                    let _ = write!(text, ",\"total\":{total}");
                }
                text.push('}');
            }
            text.push(']');
            let _ = write!(text, ",\"at\":{}", entry.at);
            if entry.loose {
                text.push_str(",\"loose\":true");
            }
            text.push('}');
        }
        text.push_str("],\"counts\":[");
        for (at, (key, count)) in self.counts.iter().enumerate() {
            if at > 0 {
                text.push(',');
            }
            let _ = write!(text, "[{},{count}]", quoted(key));
        }
        text.push(']');
        if !self.batch.is_empty() {
            text.push_str(",\"pending\":[");
            for (at, (key, count)) in self.batch.iter().enumerate() {
                if at > 0 {
                    text.push(',');
                }
                let _ = write!(text, "[{},{count}]", quoted(key));
            }
            text.push(']');
        }
        text.push('}');
        text
    }

    /// Records the changes made: appended to the journal while the index is
    /// big, else (or when the journal has grown to half the index file, or
    /// cannot be written) the whole index is written again.
    pub(super) fn save(&mut self) -> bool {
        let big = self.entries.len() > WHOLE_UNTIL;
        let small_journal = self.journal_len.saturating_mul(2) < self.snapshot_len;
        if big && small_journal && self.base.is_some() && !self.ops.is_empty() && self.append() {
            self.ops.clear();
            self.dirty = false;
            self.write_failed = false;
            self.last_write = Instant::now();
            return true;
        }
        self.snapshot()
    }

    /// Adds the changes in memory to the journal.
    pub(super) fn append(&mut self) -> bool {
        let Some(base) = self.base else {
            return false;
        };
        let mut text = String::new();
        if self.journal_len == 0 {
            let _ = writeln!(text, "{{\"base\":\"{base:016x}\"}}");
        }
        for op in &self.ops {
            text.push_str(op);
            text.push('\n');
        }
        let done = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.folder.join(JOURNAL_FILE))
            .and_then(|mut file| file.write_all(text.as_bytes()));
        if done.is_err() {
            return false;
        }
        self.journal_len += text.len() as u64;
        self.written += text.len() as u64;
        true
    }

    /// Writes the whole index as a temporary file and renames it over the old
    /// one; the journal it makes useless goes after.
    pub(super) fn snapshot(&mut self) -> bool {
        let temp = self.folder.join(INDEX_TEMP);
        let text = self.serialize();
        let written =
            fs::write(&temp, &text).and_then(|()| fs::rename(&temp, self.folder.join(INDEX_FILE)));
        self.last_write = Instant::now();
        if written.is_ok() {
            self.written += text.len() as u64;
            self.snapshot_len = text.len() as u64;
            self.base = Some(fnv(text.as_bytes()));
            self.journal_len = 0;
            self.ops.clear();
            let _ = fs::remove_file(self.folder.join(JOURNAL_FILE));
        }
        if written.is_err() {
            let _ = fs::remove_file(&temp);
            self.dirty = true;
            if !self.write_failed {
                self.write_failed = true;
                let notice = Notice {
                    id: NOTICES.fetch_add(1, Ordering::Relaxed),
                    code: "index-write-failed",
                    detail: "the index could not be written; it is kept in memory".to_string(),
                };
                self.reports.push(notice.json());
            }
            return false;
        }
        self.write_failed = false;
        self.dirty = false;
        true
    }
}
