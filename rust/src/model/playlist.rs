//! What a playlist says: its text, the addresses it names and the cache names
//! of those addresses.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use crate::model::download::name_of;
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
    /// The addresses whose cache name is not their own. The JavaScript proxy
    /// names a relative line without its query, so the file of such an address
    /// takes that name and both proxies find it. The origin is still asked for
    /// the address with its query.
    names: HashMap<String, String>,
    /// The addresses of playlists with an `EXT-X-MAP`: fragmented MP4.
    fmp4: HashSet<String>,
    /// Every address a served playlist listed.
    listed: HashSet<String>,
}

impl Names {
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

    /// Takes in what the playlist at `base` listed.
    pub fn learn(&self, found: &[Reference], base: &Address, denylist: &[String], fmp4: bool) {
        let named: Vec<_> = found
            .iter()
            .map(|(reference, address)| {
                let own = cache_name::file_name(address, denylist);
                let javascript = cache_name::without_query(reference)
                    .and_then(|cut| absolute(cut, base))
                    .and_then(|cut| cache_name::file_name(&cut, denylist));
                (address, own, javascript)
            })
            .collect();
        // Lines whose queries tell them apart must not share one file: a name
        // that two different files of this playlist would take is not taken.
        let mut users: HashMap<&str, &str> = HashMap::new();
        let mut shared = HashSet::new();
        for (address, own, javascript) in &named {
            let file = own.as_deref().unwrap_or(address);
            if let Some(name) = javascript.as_deref().or(own.as_deref()) {
                if *users.entry(name).or_insert(file) != file {
                    shared.insert(name);
                }
            }
        }
        let mut learnt = self.lock();
        // The last playlist served decides.
        for (address, own, javascript) in &named {
            learnt.listed.insert((*address).clone());
            match javascript {
                Some(name) if Some(name) != own.as_ref() && !shared.contains(name.as_str()) => {
                    learnt.names.insert((*address).clone(), name.clone());
                }
                _ => {
                    learnt.names.remove(*address);
                }
            }
            if fmp4 {
                learnt.fmp4.insert((*address).clone());
            } else {
                learnt.fmp4.remove(*address);
            }
        }
    }
}

/// The text of a playlist, when `body` is one.
pub(crate) fn playlist_text(body: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(body).ok()?;
    // One byte order mark may open the file; the text goes on without it.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    text.starts_with("#EXTM3U").then_some(text)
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
