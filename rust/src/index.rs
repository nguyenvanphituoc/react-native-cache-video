//! The core's cache index: the one record of what is cached in a folder, and
//! the eviction by the three built-in policies of the JavaScript library
//! (`FreePolicy`, `LFUPolicy`, `LFUSizePolicy`), which pick the same victims
//! here as `src/Provider/MemoryCache*.ts` do there.
//!
//! The index is made only when the app asks for it (`Index::start`, with the
//! folder flagged as owned by the index); nothing here runs for the default
//! proxy, a custom policy or a `urlKeyExtractor`. It is one file in the cache
//! folder, written whole as a temporary file and renamed, so a reader sees the
//! old index or the new one. Its name starts with `rncv-core-`, which neither
//! the JavaScript registry (`react-native-cache-video`) nor a cached file
//! (`react-native-cache-video-<name>`) does. The core reads the old JavaScript
//! registry once, to carry it over, and never writes or deletes it; the marker
//! that it was read lives in the index.
//!
//! A video is an *owner*: the name of its main file (the playlist, or the MP4)
//! and the files that go with it. Only files named `react-native-cache-video-…`
//! are ever indexed, evicted or adopted.
//!
//! Locks: the journal may call into the index while it holds its own lock, so
//! the index never calls the journal.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use crate::download::{forget_total, save_total};
use crate::registry::{array, quoted};

/// The index file, in the cache folder.
pub const INDEX_FILE: &str = "rncv-core-index.json";
/// Where the next index is written before it is renamed to `INDEX_FILE`.
const INDEX_TEMP: &str = "rncv-core-index.json.tmp";
/// A damaged index is kept under this name and a number.
const DAMAGED: &str = "rncv-core-index.damaged-";
/// The JavaScript registry, which the core only reads.
const REGISTRY_FILE: &str = "react-native-cache-video";
/// What every cached file's name starts with.
const DATA_PREFIX: &str = "react-native-cache-video-";
/// A download in progress, as `download.rs` names it.
const PART_SUFFIX: &str = ".core.part";
const VERSION: u64 = 1;
/// A read does not write the index at once; a change of structure does.
const ACCESS_WRITE_EVERY: Duration = Duration::from_secs(5);
const MAX_KEY: usize = 1024;
/// JavaScript's `LFUSizePolicy` looks at this many candidates at most.
const CANDIDATES: u32 = 10;
/// ... and never takes the last entries.
const KEEP_AT_LEAST: usize = 2;
/// The largest count a JSON number holds exactly.
const MAX_EXACT: f64 = 9_007_199_254_740_992.0;

static NOTICES: AtomicU64 = AtomicU64::new(1);

/// Which policy decides, as the app names it: 0, 1 or 2.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PolicyKind {
    /// Nothing is ever evicted.
    Free,
    /// At most `capacity` videos.
    Lfu,
    /// At most `capacity` bytes.
    LfuSize,
}

impl PolicyKind {
    pub fn from_code(code: i32) -> Option<Self> {
        match code {
            0 => Some(Self::Free),
            1 => Some(Self::Lfu),
            2 => Some(Self::LfuSize),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Free => "free",
            Self::Lfu => "lfu",
            Self::LfuSize => "lfu-size",
        }
    }
}

/// Why a call was refused; each has a stable name and code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IndexError {
    /// A value that is not what the call takes.
    BadArgument,
    /// No index was started.
    NoIndex,
    /// A capacity that is not a whole number above zero.
    BadLimit,
    /// The cache folder cannot be written.
    Unwritable,
}

impl IndexError {
    pub fn code(self) -> i32 {
        match self {
            Self::BadArgument => -1,
            Self::NoIndex => -3,
            Self::BadLimit => -4,
            Self::Unwritable => -5,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::BadArgument => "bad-argument",
            Self::NoIndex => "no-index",
            Self::BadLimit => "bad-limit",
            Self::Unwritable => "unwritable",
        }
    }
}

/// One file of a video, as the app registers it.
pub struct NewFile<'a> {
    /// The file's name in the cache folder (an absolute path inside it is
    /// accepted and cut to its name).
    pub name: &'a str,
    /// What the app believes it holds; must be above 0. The size on disk is
    /// what is counted.
    pub bytes: u64,
    /// The length of the whole resource, for a part kept under its own name.
    pub total: Option<u64>,
}

/// Something the app should know about the index it was given.
#[derive(Clone, Debug)]
pub struct Notice {
    /// Unique in the process; the same notice also waits in the poll queue.
    pub id: u64,
    /// `index-damaged`, `index-unknown-version`, `index-empty`,
    /// `migration-skipped` or `index-write-failed`.
    pub code: &'static str,
    pub detail: String,
}

impl Notice {
    pub fn json(&self) -> String {
        format!(
            "{{\"kind\":\"notice\",\"id\":{},\"code\":\"{}\",\"detail\":{}}}",
            self.id,
            self.code,
            quoted(&self.detail)
        )
    }
}

/// What `Index::start` gives.
pub struct Started {
    pub index: Arc<Index>,
    pub notices: Vec<Notice>,
}

#[derive(Clone)]
struct FileRec {
    name: String,
    bytes: u64,
    total: Option<u64>,
}

struct Entry {
    key: String,
    files: Vec<FileRec>,
    /// A file adopted at start that nobody listed. It is not a video the app
    /// counted, so a count limit neither counts nor evicts it; a size limit
    /// may still evict it. Written as `"loose":true`; an older index has none.
    loose: bool,
}

impl Entry {
    fn bytes(&self) -> u64 {
        self.files.iter().map(|file| file.bytes).sum()
    }
}

struct Inner {
    folder: PathBuf,
    kind: PolicyKind,
    capacity: u64,
    /// Oldest use first, as JavaScript's `Map` keeps them.
    entries: Vec<Entry>,
    /// JavaScript's `referenceBit`, in its order. Always one per entry.
    counts: Vec<(String, u64)>,
    using: HashMap<String, usize>,
    reports: Vec<String>,
    dirty: bool,
    last_write: Instant,
    write_failed: bool,
}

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

fn limit_of(capacity: f64) -> Result<u64, IndexError> {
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
        if !inner.save() {
            return Err(IndexError::Unwritable);
        }
        if inner.evict(None) {
            inner.save();
        }
        for notice in &notices {
            inner.reports.push(notice.json());
        }
        Ok(Started {
            index: Arc::new(Self {
                inner: Mutex::new(inner),
            }),
            notices,
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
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
        let Some(at) = inner.position(owner) else {
            return false;
        };
        let entry = inner.entries.remove(at);
        inner.entries.push(entry);
        match inner.counts.iter_mut().find(|(key, _)| key == owner) {
            Some((_, count)) => *count += 1,
            None => inner.counts.push((owner.to_string(), 0)),
        }
        inner.dirty = true;
        if inner.evict(Some(owner)) || inner.last_write.elapsed() >= ACCESS_WRITE_EVERY {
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
        if let Some(at) = inner.position(owner) {
            let entry = inner.entries.remove(at);
            inner.counts.retain(|(key, _)| key != owner);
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
        for name in extra {
            if valid_name(name) && !names.contains(name) {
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

impl Inner {
    fn position(&self, key: &str) -> Option<usize> {
        self.entries.iter().position(|entry| entry.key == key)
    }

    fn notice(&mut self, notices: &mut Vec<Notice>, code: &'static str, detail: String) {
        notices.push(Notice {
            id: NOTICES.fetch_add(1, Ordering::Relaxed),
            code,
            detail,
        });
    }

    /// The name and size of a file that may be registered.
    fn checked(&self, given: &str) -> Option<(String, u64)> {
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
    fn place(&mut self, owner: &str, file: FileRec) {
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

    /// Deletes the named files from disk; the names of those that are gone.
    fn delete(&mut self, names: &[String]) -> Vec<String> {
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

    /// The owners that may not go: in use, or with a download in progress.
    fn protected(&self) -> HashSet<String> {
        let mut protected: HashSet<String> = self.using.keys().cloned().collect();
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

    /// JavaScript's `findVictim` / `findLFUKey`: the counted entry used least,
    /// the first of a tie in the order the counts were made; when nothing is
    /// counted (a count of 0 is "not counted yet"), the oldest by use.
    fn pick(&self, skip: impl Fn(&str) -> bool) -> Option<String> {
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
    /// never goes in this pass. `true` when something was evicted.
    fn evict(&mut self, spared: Option<&str>) -> bool {
        if self.kind == PolicyKind::Free {
            return false;
        }
        let protected = self.protected();
        let mut evicted = false;
        if self.kind == PolicyKind::Lfu {
            let loose: HashSet<String> = self
                .entries
                .iter()
                .filter(|entry| entry.loose)
                .map(|entry| entry.key.clone())
                .collect();
            while (self.entries.len() - loose.len()) as u64 > self.capacity {
                let skip = |key: &str| {
                    Some(key) == spared || protected.contains(key) || loose.contains(key)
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
        let mut looked = 0;
        while total > self.capacity {
            looked += 1;
            if self.entries.len() <= KEEP_AT_LEAST || looked > CANDIDATES {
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

    /// Removes one video and its files, and queues the report. The bytes freed.
    fn evict_one(&mut self, key: &str) -> u64 {
        let Some(at) = self.position(key) else {
            return 0;
        };
        let entry = self.entries.remove(at);
        self.counts.retain(|(have, _)| have != key);
        let bytes = entry.bytes();
        let names: Vec<String> = entry.files.into_iter().map(|file| file.name).collect();
        self.delete(&names);
        self.reports.push(format!(
            "{{\"kind\":\"evicted\",\"owner\":{},\"files\":{},\"bytes\":{bytes}}}",
            quoted(key),
            array(names.iter().map(|name| quoted(name)))
        ));
        self.dirty = true;
        bytes
    }

    // ---- the file -------------------------------------------------------------

    fn serialize(&self) -> String {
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
        text.push_str("]}");
        text
    }

    /// Writes the index as a temporary file and renames it over the old one.
    fn save(&mut self) -> bool {
        let temp = self.folder.join(INDEX_TEMP);
        let written = fs::write(&temp, self.serialize())
            .and_then(|()| fs::rename(&temp, self.folder.join(INDEX_FILE)));
        self.last_write = Instant::now();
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

    /// Reads the index of the folder into `self`, or migrates, or adopts.
    /// `totals` gets the lengths of whole resources that the old registry held.
    fn load(
        &mut self,
        notices: &mut Vec<Notice>,
        totals: &mut HashMap<String, u64>,
    ) -> Result<(), IndexError> {
        // What a killed write left; the index file itself is still whole.
        let _ = fs::remove_file(self.folder.join(INDEX_TEMP));
        self.remove_parts();
        let path = self.folder.join(INDEX_FILE);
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
    fn damaged(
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

    fn remove_parts(&self) {
        if let Ok(listing) = fs::read_dir(&self.folder) {
            for item in listing.flatten() {
                if item.file_name().to_string_lossy().ends_with(PART_SUFFIX) {
                    let _ = fs::remove_file(item.path());
                }
            }
        }
    }

    /// Fills `self` from a parsed index; `false` when it is not well formed.
    fn adopt_index(&mut self, json: &Json) -> bool {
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
        self.entries = parsed;
        self.counts = parsed_counts;
        true
    }

    /// Drops what the disk no longer has, takes the sizes from the disk, gives
    /// every video a count and adopts the cached files nobody lists.
    fn reconcile(&mut self, totals: &HashMap<String, u64>) {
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
        for (_, name, bytes) in loose {
            let total = totals.get(&name).copied();
            self.entries.push(Entry {
                key: name.clone(),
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
    fn migrate(&mut self, notices: &mut Vec<Notice>, totals: &mut HashMap<String, u64>) {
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

/// The name of a file at the end of a path of the JavaScript registry.
fn base_name(path: &str) -> Option<String> {
    let name = path.rsplit('/').next()?;
    (name.starts_with(DATA_PREFIX) && valid_name(name)).then(|| name.to_string())
}

fn valid_key(key: &str) -> bool {
    !key.is_empty() && key.len() <= MAX_KEY && !key.contains('\0')
}

/// A file of the cache: relative, in the folder itself, named as the cache
/// names its files.
fn valid_name(name: &str) -> bool {
    name.starts_with(DATA_PREFIX)
        && name.len() <= 255
        && !name.contains(['/', '\\', '\0'])
        && !name.contains("..")
        && !name.ends_with(PART_SUFFIX)
        && !name.ends_with(".part")
}

// ---- a small JSON reader, for the two files the core reads ----------------------

#[derive(Debug)]
enum Json {
    Null,
    /// `true` or `false`; the loose flag is the only one read.
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(members) => members
                .iter()
                .find_map(|(name, value)| (name == key).then_some(value)),
            _ => None,
        }
    }

    /// The members of an object, in the order they were written.
    fn members(&self) -> impl Iterator<Item = (&str, &Json)> {
        let members: &[(String, Json)] = match self {
            Json::Obj(members) => members,
            _ => &[],
        };
        members.iter().map(|(name, value)| (name.as_str(), value))
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(text) => Some(text),
            _ => None,
        }
    }

    fn as_arr(&self) -> Option<&Vec<Json>> {
        match self {
            Json::Arr(items) => Some(items),
            _ => None,
        }
    }

    fn as_u64(&self) -> Option<u64> {
        match self {
            Json::Num(number)
                if number.is_finite()
                    && *number >= 0.0
                    && number.fract() == 0.0
                    && *number <= MAX_EXACT =>
            {
                Some(*number as u64)
            }
            _ => None,
        }
    }
}

/// The value of the whole text; `None` when it is not JSON or has more after it.
fn parse(text: &str) -> Option<Json> {
    let mut reader = Reader {
        text: text.as_bytes(),
        at: 0,
        depth: 0,
    };
    let value = reader.value()?;
    reader.blanks();
    (reader.at == reader.text.len()).then_some(value)
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
    depth: usize,
}

impl Reader<'_> {
    fn blanks(&mut self) {
        while matches!(self.text.get(self.at), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
    }

    fn eat(&mut self, byte: u8) -> bool {
        self.blanks();
        let found = self.text.get(self.at) == Some(&byte);
        if found {
            self.at += 1;
        }
        found
    }

    fn word(&mut self, word: &str, value: Json) -> Option<Json> {
        let end = self.at + word.len();
        (self.text.get(self.at..end)? == word.as_bytes()).then(|| {
            self.at = end;
            value
        })
    }

    fn value(&mut self) -> Option<Json> {
        self.blanks();
        match *self.text.get(self.at)? {
            b'{' | b'[' => {
                self.depth += 1;
                if self.depth > 64 {
                    return None;
                }
                let value = if self.text[self.at] == b'{' {
                    self.object()
                } else {
                    self.array()
                };
                self.depth -= 1;
                value
            }
            b'"' => self.string().map(Json::Str),
            b't' => self.word("true", Json::Bool(true)),
            b'f' => self.word("false", Json::Bool(false)),
            b'n' => self.word("null", Json::Null),
            b'-' | b'0'..=b'9' => {
                let start = self.at;
                while matches!(
                    self.text.get(self.at),
                    Some(b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9')
                ) {
                    self.at += 1;
                }
                let number = std::str::from_utf8(&self.text[start..self.at]).ok()?;
                number.parse().ok().map(Json::Num)
            }
            _ => None,
        }
    }

    fn object(&mut self) -> Option<Json> {
        self.at += 1;
        let mut members = Vec::new();
        if self.eat(b'}') {
            return Some(Json::Obj(members));
        }
        loop {
            self.blanks();
            let name = self.string()?;
            if !self.eat(b':') {
                return None;
            }
            members.push((name, self.value()?));
            if self.eat(b'}') {
                return Some(Json::Obj(members));
            }
            if !self.eat(b',') {
                return None;
            }
        }
    }

    fn array(&mut self) -> Option<Json> {
        self.at += 1;
        let mut items = Vec::new();
        if self.eat(b']') {
            return Some(Json::Arr(items));
        }
        loop {
            items.push(self.value()?);
            if self.eat(b']') {
                return Some(Json::Arr(items));
            }
            if !self.eat(b',') {
                return None;
            }
        }
    }

    fn hex4(&mut self) -> Option<u32> {
        let digits = self.text.get(self.at..self.at + 4)?;
        self.at += 4;
        u32::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
    }

    fn string(&mut self) -> Option<String> {
        if self.text.get(self.at) != Some(&b'"') {
            return None;
        }
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let byte = *self.text.get(self.at)?;
            self.at += 1;
            match byte {
                b'"' => return String::from_utf8(out).ok(),
                b'\\' => {
                    let escaped = *self.text.get(self.at)?;
                    self.at += 1;
                    let plain = match escaped {
                        b'"' | b'\\' | b'/' => escaped,
                        b'b' => 8,
                        b'f' => 12,
                        b'n' => b'\n',
                        b'r' => b'\r',
                        b't' => b'\t',
                        b'u' => {
                            let mut unit = self.hex4()?;
                            if (0xD800..0xDC00).contains(&unit) {
                                if self.text.get(self.at..self.at + 2)? != b"\\u" {
                                    return None;
                                }
                                self.at += 2;
                                let low = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&low) {
                                    return None;
                                }
                                unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                            }
                            let mut buffer = [0u8; 4];
                            out.extend_from_slice(
                                char::from_u32(unit)?.encode_utf8(&mut buffer).as_bytes(),
                            );
                            continue;
                        }
                        _ => return None,
                    };
                    out.push(plain);
                }
                0..=0x1f => return None,
                _ => out.push(byte),
            }
        }
    }
}
