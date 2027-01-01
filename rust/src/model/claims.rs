//! Whose resource each file of the cache folder holds: which stored playlist
//! listed it, and under which name of its own. Kept beside the folder, in a
//! file of its own, so that it holds across restarts and with the origin out of
//! reach. A line is `<file name>\t<playlist's file name>\t<own name>`; names
//! are those without the folder's prefix.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::model::download::forget_total;
use crate::model::policy::cache_name;

/// What the file's name adds to the folder's.
const SUFFIX: &str = ".rncv-names";

#[derive(Default)]
pub(crate) struct Claims {
    folder: PathBuf,
    /// Without a folder nothing is noted on disk.
    file: Option<PathBuf>,
    /// Of each name: the playlists that listed it, each with its own name there.
    by_name: HashMap<String, Vec<(String, String)>>,
    /// Lines not yet written.
    unsaved: String,
}

impl Claims {
    /// What earlier runs noted of `folder`. A note of a name with no file left
    /// says nothing any more and is dropped.
    pub fn open(folder: &Path) -> Self {
        let file = folder.file_name().map(|name| {
            let mut name = OsString::from(name);
            name.push(SUFFIX);
            folder.with_file_name(name)
        });
        let mut claims = Self {
            folder: folder.to_path_buf(),
            file,
            ..Self::default()
        };
        let noted = claims.file.as_ref().map(fs::read_to_string);
        let Some(Ok(noted)) = noted else {
            return claims;
        };
        let prefix = cache_name::file_in(Path::new(""), "");
        let prefix = prefix.to_string_lossy();
        let kept: HashSet<String> = fs::read_dir(folder)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                Some(cache_name::whole_of(name.strip_prefix(&*prefix)?))
            })
            .collect();
        for line in noted.lines() {
            let mut parts = line.split('\t');
            let (Some(name), Some(playlist), Some(own)) =
                (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if kept.contains(name) {
                claims.record(name, own, playlist);
            }
        }
        claims.rewrite();
        claims
    }

    /// Whether the folder holds the file called `name`.
    pub fn on_disk(&self, name: &str) -> bool {
        self.file.is_some() && cache_name::file_in(&self.folder, name).is_file()
    }

    /// Whether `playlist` may keep the resource it names `own` under `name`: no
    /// one has the name, or this playlist or this very resource does.
    pub fn free(&self, name: &str, own: &str, playlist: &str) -> bool {
        self.by_name.get(name).is_none_or(|claims| {
            claims
                .iter()
                .any(|(other, its)| other == playlist || its == own)
        })
    }

    pub fn record(&mut self, name: &str, own: &str, playlist: &str) {
        let claims = self.by_name.entry(name.to_string()).or_default();
        if claims.iter().all(|(other, _)| other != playlist) {
            claims.push((playlist.to_string(), own.to_string()));
            self.unsaved
                .push_str(&format!("{name}\t{playlist}\t{own}\n"));
        }
    }

    /// Forgets the claims on `name` and removes its file and its parts.
    pub fn release(&mut self, name: &str) {
        if self.by_name.remove(name).is_none() {
            return;
        }
        let file = cache_name::file_in(&self.folder, name);
        let whole = file.file_name().map(|name| name.to_string_lossy());
        let listing = fs::read_dir(&self.folder).into_iter().flatten().flatten();
        for entry in listing {
            let found = entry.file_name().to_string_lossy().into_owned();
            if whole.as_deref() == Some(&*cache_name::whole_of(&found)) {
                forget_total(&entry.path());
                let _ = fs::remove_file(entry.path());
            }
        }
        self.rewrite();
    }

    /// Whether a playlist that is still stored and is not one of `removed`
    /// listed `name`.
    pub fn used_elsewhere(&self, name: &str, removed: &BTreeSet<String>) -> bool {
        self.by_name.get(name).is_some_and(|claims| {
            claims
                .iter()
                .any(|(playlist, _)| !removed.contains(playlist) && self.on_disk(playlist))
        })
    }

    /// Writes the notes made since the last time. A note that cannot be written
    /// holds until the server stops.
    pub fn save(&mut self) {
        let lines = std::mem::take(&mut self.unsaved);
        // Where a file is in the folder's place, nothing is kept to note.
        let folder = !self.folder.is_file();
        if let (Some(file), false, true) = (&self.file, lines.is_empty(), folder) {
            let open = OpenOptions::new().create(true).append(true).open(file);
            let _ = open.and_then(|mut file| file.write_all(lines.as_bytes()));
        }
    }

    /// Writes the file anew, with what is held now.
    fn rewrite(&mut self) {
        self.unsaved.clear();
        let Some(file) = &self.file else {
            return;
        };
        let lines: String = self
            .by_name
            .iter()
            .flat_map(|(name, claims)| {
                claims
                    .iter()
                    .map(move |(playlist, own)| format!("{name}\t{playlist}\t{own}\n"))
            })
            .collect();
        let _ = match lines.is_empty() {
            true => fs::remove_file(file),
            false => {
                let temp = file.with_extension("rncv-tmp");
                fs::write(&temp, lines).and_then(|()| fs::rename(&temp, file))
            }
        };
    }
}
