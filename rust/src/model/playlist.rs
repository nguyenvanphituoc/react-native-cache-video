//! What a playlist says: its text, the addresses it names and the cache names
//! of those addresses.

use std::borrow::Cow;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::model::claims::Claims;
use crate::model::download::name_of;
use crate::model::naming::Naming;
use crate::model::policy::cache_name::{self, Address};
use crate::model::{Cache, Core};
/// One address of a playlist: the line or attribute as written, and the
/// origin address it stands for.
pub(crate) type Reference = (String, String);

/// What the served playlists said about their addresses.
#[derive(Default)]
pub(crate) struct Names(Mutex<Learnt>);

#[derive(Default)]
struct Learnt {
    /// The addresses whose cache name is not their own.
    names: HashMap<String, String>,
    /// The addresses that are named by another, stable one.
    stable: HashMap<String, String>,
    /// The addresses of playlists with an `EXT-X-MAP`: fragmented MP4.
    fmp4: HashSet<String>,
    /// Every address a served playlist listed.
    listed: HashSet<String>,
    /// Whose resource each cache name holds, also from earlier runs.
    claims: Claims,
}

/// An address of a playlist with the name its file takes and its own name.
struct Named<'a> {
    address: &'a String,
    /// The address its names come from.
    by: String,
    name: Option<String>,
    own: Option<String>,
}

impl Learnt {
    /// The names of what a playlist, stored as `playlist`, lists.
    ///
    /// The JavaScript proxy of earlier versions named a relative line without
    /// its query, and the file of such an address keeps that name, so that what
    /// it wrote still serves and a token the app did not name changes nothing.
    /// It takes its own name instead when the shorter one stands for another
    /// resource: of this playlist, or of another one.
    fn resolve<'a>(
        &self,
        found: &'a [Reference],
        naming: &Naming,
        denylist: &[String],
        playlist: &str,
    ) -> Vec<Named<'a>> {
        let named: Vec<_> = found
            .iter()
            .map(|(reference, address)| {
                let by = naming.address_of(reference);
                let by = by.unwrap_or_else(|| address.clone());
                let own = cache_name::file_name(&by, denylist);
                let shorter = cache_name::without_query(reference)
                    .and_then(|cut| naming.address_of(cut))
                    .and_then(|cut| cache_name::file_name(&cut, denylist));
                (address, by, own, shorter)
            })
            .collect();
        // Lines whose queries tell them apart must not share one file: a name
        // that two different files of this playlist would take is not taken.
        let mut users: HashMap<&str, &str> = HashMap::new();
        let mut shared = HashSet::new();
        for (address, _, own, shorter) in &named {
            let file = own.as_deref().unwrap_or(address);
            if let Some(name) = shorter.as_deref().or(own.as_deref()) {
                if *users.entry(name).or_insert(file) != file {
                    shared.insert(name);
                }
            }
        }
        named
            .iter()
            .map(|(address, by, own, shorter)| {
                let takes_shorter = match (own, shorter) {
                    (Some(own), Some(short)) => {
                        own != short
                            && !shared.contains(short.as_str())
                            // A file under its own name is this one for sure.
                            && !self.claims.on_disk(own)
                            && self.claims.free(short, own, playlist)
                    }
                    _ => false,
                };
                Named {
                    address,
                    by: by.clone(),
                    name: if takes_shorter {
                        shorter.clone()
                    } else {
                        own.clone()
                    },
                    own: own.clone(),
                }
            })
            .collect()
    }
}

impl Names {
    /// The names for the cache `folder`, with what earlier runs noted of it.
    pub fn open(folder: Option<&Path>) -> Self {
        let learnt = Learnt {
            claims: folder.map(Claims::open).unwrap_or_default(),
            ..Learnt::default()
        };
        Self(Mutex::new(learnt))
    }

    fn lock(&self) -> MutexGuard<'_, Learnt> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn get(&self, address: &str) -> Option<String> {
        self.lock().names.get(address).cloned()
    }

    pub fn in_fmp4(&self, address: &str) -> bool {
        self.lock().fmp4.contains(address)
    }

    /// Whether a served playlist listed `address`.
    pub fn listed(&self, address: &str) -> bool {
        self.lock().listed.contains(address)
    }

    /// Whether a stored playlist other than `removed` listed the file `name`.
    pub fn used_elsewhere(&self, name: &str, removed: &BTreeSet<String>) -> bool {
        self.lock().claims.used_elsewhere(name, removed)
    }

    /// The stable address `address` is named by: itself, unless a redirected
    /// playlist listed it.
    pub fn stable(&self, address: &str) -> String {
        let stable = self.lock().stable.get(address).cloned();
        stable.unwrap_or_else(|| address.to_string())
    }

    /// Each address the playlist lists, with the address it is named by and its
    /// cache name, as a request takes it; nothing is learnt.
    pub fn of(
        &self,
        found: &[Reference],
        naming: &Naming,
        denylist: &[String],
        playlist: &str,
    ) -> Vec<(String, String, String)> {
        let learnt = self.lock();
        let named = learnt.resolve(found, naming, denylist, playlist);
        named
            .into_iter()
            .filter_map(|one| Some((one.address.clone(), one.by, one.name?)))
            .collect()
    }

    /// Takes in what a playlist, stored as `playlist`, listed.
    pub fn learn(
        &self,
        found: &[Reference],
        naming: &Naming,
        denylist: &[String],
        playlist: &str,
        fmp4: bool,
    ) {
        let mut learnt = self.lock();
        let named = learnt.resolve(found, naming, denylist, playlist);
        // The last playlist served decides.
        for one in named {
            learnt.listed.insert(one.address.clone());
            if &one.by == one.address {
                learnt.stable.remove(one.address);
            } else {
                learnt.stable.insert(one.address.clone(), one.by.clone());
            }
            let direct = cache_name::file_name(one.address, denylist);
            match (&one.name, &one.own) {
                (Some(name), Some(own)) => {
                    // A line that has only its own name takes it back from
                    // another resource: that file goes.
                    if name == own && !learnt.claims.free(name, own, playlist) {
                        learnt.claims.release(name);
                        learnt.names.retain(|_, taken| taken != name);
                    }
                    learnt.claims.record(name, own, playlist);
                    if direct.as_ref() == Some(name) {
                        learnt.names.remove(one.address);
                    } else {
                        learnt.names.insert(one.address.clone(), name.clone());
                    }
                }
                _ => {
                    learnt.names.remove(one.address);
                }
            }
            if fmp4 {
                learnt.fmp4.insert(one.address.clone());
            } else {
                learnt.fmp4.remove(one.address);
            }
        }
        learnt.claims.save();
    }
}

/// The text of a playlist, when `body` is one. Byte order marks and blank
/// lines may stand before its header; the text goes on without them.
pub(crate) fn playlist_text(body: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(body).ok()?;
    let text = text.trim_start_matches(|c: char| c == '\u{feff}' || c.is_ascii_whitespace());
    text.starts_with("#EXTM3U").then_some(text)
}

/// The line that a stored playlist carries when its origin answered from another
/// address than the one asked for: its relative lines stand for that one.
const BASE: &str = "#EXT-X-RNCV-BASE:";

/// What is stored of the playlist `body`: the origin's own bytes; after a
/// redirect with a note of the address they came from, under the header.
pub(crate) fn to_store<'a>(body: &'a [u8], moved_to: Option<&str>) -> Cow<'a, [u8]> {
    let lines = playlist_text(body).and_then(|text| text.split_once('\n'));
    match (moved_to, lines) {
        (Some(address), Some((header, rest))) => {
            Cow::Owned(format!("{header}\n{BASE}{address}\n{rest}").into_bytes())
        }
        _ => Cow::Borrowed(body),
    }
}

/// A stored playlist as the origin sent it, and where it came from after a
/// redirect.
pub(crate) fn from_store(text: &str) -> (Cow<'_, str>, Option<Address>) {
    let noted = text.split_inclusive('\n').nth(1);
    let Some(line) = noted.filter(|line| line.starts_with(BASE)) else {
        return (Cow::Borrowed(text), None);
    };
    let address = cache_name::parse(line[BASE.len()..].trim_end());
    (Cow::Owned(text.replacen(line, "", 1)), address)
}

/// Whether a body that ended where the connection closed, with nothing to say
/// its length, is a whole playlist: a media playlist ends with its end tag. A
/// master playlist has none; `Check::Again` asks for it once more.
pub(crate) fn closed_whole(text: &str) -> Closed {
    let last = text.lines().map(str::trim).rfind(|line| !line.is_empty());
    let mut variant = false;
    let mut variants = 0;
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if line.starts_with("#EXT-X-STREAM-INF") {
            variant = true;
        } else if variant && !line.starts_with('#') {
            (variant, variants) = (false, variants + 1);
        }
    }
    if last == Some("#EXT-X-ENDLIST") {
        Closed::Whole
    } else if variants > 0 && !variant && text.ends_with('\n') {
        Closed::IfTheSameAgain
    } else {
        Closed::Cut
    }
}

pub(crate) enum Closed {
    Whole,
    IfTheSameAgain,
    Cut,
}

/// The file names of what `found` lists, as requests for it will take them,
/// each with whether it is a playlist.
pub(crate) fn listed(core: &Core, found: &[Reference], cache: &Cache) -> Vec<(bool, String)> {
    let denylist = cache.denylist();
    found
        .iter()
        .filter_map(|(_, address)| {
            let playlist = cache_name::parse(address)
                .is_some_and(|url| cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8"));
            let name = core
                .names
                .get(address)
                .or_else(|| cache_name::file_name(address, &denylist))?;
            let file = cache_name::file_in(&cache.folder, &name);
            Some((playlist, name_of(&file)?.to_string()))
        })
        .collect()
}

/// The origin address `reference` stands for in the playlist at `base`; `None`
/// for another scheme.
pub(crate) fn absolute(reference: &str, base: &Address) -> Option<String> {
    if reference.is_empty() {
        return None;
    }
    let first = reference.split(['/', '?', '#']).next().unwrap_or(reference);
    if let Some((scheme, _)) = first.split_once(':') {
        let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
        return web.then(|| reference.to_string());
    }
    let Address {
        scheme, host, path, ..
    } = base;
    Some(if reference.starts_with("//") {
        format!("{scheme}:{reference}")
    } else if reference.starts_with('/') {
        format!("{scheme}://{host}{reference}")
    } else if reference.starts_with('?') {
        format!("{scheme}://{host}{path}{reference}")
    } else {
        let folder = &path[..=path.rfind('/').unwrap_or(0)];
        format!("{scheme}://{host}{folder}{reference}")
    })
}
