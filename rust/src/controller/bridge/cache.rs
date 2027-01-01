//! Asking whether a video is cached, and removing one, by its address.

use std::collections::BTreeSet;
use std::fs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::Arc;

use super::indexing::the_index;
use super::server::{journal, kept, running};
use crate::model::download::{forget_total, name_of};
use crate::model::naming::Naming;
use crate::model::origin;
use crate::model::playlist::{from_store, playlist_text};
use crate::model::policy::{self, cache_name};
use crate::model::Core;
use crate::view::dto::{cache as dto, error};
use crate::view::http::playlist::rewrite_collecting;

/// A longer address could not be asked of the server either.
const MAX_ADDRESS: usize = 32 * 1024;

/// The running server, if it keeps what it serves. It is let go at once: what
/// follows may take long.
fn caching() -> Option<Arc<Core>> {
    running()
        .as_ref()
        .filter(|server| server.is_caching())
        .map(|server| Arc::clone(server.core()))
}

/// Why `address` names no video that is kept, if it does not.
fn refusal(address: &str) -> Option<String> {
    if address.len() > MAX_ADDRESS {
        return Some(error::bad_argument());
    }
    if !origin::is_web_address(address) {
        return Some(error::no_key());
    }
    (!policy::is_video(address)).then(error::unsupported)
}

/// A video the app named: the caching server's state, the key of its address
/// and the name of its main file; or the answer that refuses it.
fn video(address: &str) -> Result<(Arc<Core>, String, String), String> {
    if let Some(refused) = refusal(address) {
        return Err(refused);
    }
    let core = caching().ok_or_else(error::no_server)?;
    let key = key_of(&core, address).ok_or_else(error::no_key)?;
    let file = path_of(&core, &key).ok_or_else(error::no_server)?;
    let name = name_of(&file).ok_or_else(error::no_key)?.to_string();
    Ok((core, key, name))
}

/// The key playback gives `address`.
fn key_of(core: &Core, address: &str) -> Option<String> {
    let cache = core.cache.as_ref()?;
    core.names
        .get(address)
        .or_else(|| cache_name::file_name(address, &cache.denylist()))
}

fn path_of(core: &Core, key: &str) -> Option<PathBuf> {
    let cache = core.cache.as_ref()?;
    Some(cache_name::file_in(&cache.folder, key))
}

/// `{"code":0,"key":…,"cached":bool,"path"?:…,"bytes"?:N}` for the video at
/// `address`, else a refusal. A file that is still downloading is not cached;
/// finding a cached MP4 counts as a use of it.
pub(crate) fn lookup(address: &str) -> String {
    catch_unwind(|| {
        if caching().is_none() {
            return refusal(address).unwrap_or_else(|| lookup_stopped(address));
        }
        let (core, key, name) = match video(address) {
            Ok(video) => video,
            Err(refusal) => return refusal,
        };
        let Some(file) = path_of(&core, &key) else {
            return error::no_server();
        };
        let bytes = (!core.flights.lock().contains_key(&file))
            .then(|| file.metadata().ok())
            .flatten()
            .filter(|about| about.is_file() && about.len() > 0)
            .map(|about| about.len());
        // A playlist is used when it is served, an MP4 is played from here.
        if bytes.is_some() && !name.ends_with(".m3u8") {
            if let Some(index) = the_index() {
                index.access(&name);
            }
        }
        dto::lookup(&key, bytes.map(|bytes| (file.as_path(), bytes)))
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// As `lookup`, from what the last server left on disk; nothing is being
/// written without one.
fn lookup_stopped(address: &str) -> String {
    let Some(cache) = kept() else {
        return error::no_server();
    };
    let Some(key) = cache_name::file_name(address, &cache.denylist()) else {
        return error::no_key();
    };
    let file = cache_name::file_in(&cache.folder, &key);
    let bytes = file
        .metadata()
        .ok()
        .filter(|about| about.is_file() && about.len() > 0)
        .map(|about| about.len());
    dto::lookup(&key, bytes.map(|bytes| (file.as_path(), bytes)))
}

/// Forgets the queued prefetch of the video kept in the file called `owner`;
/// with none named, of every video.
pub(super) fn drop_prefetch(owner: Option<&str>) {
    let Some(core) = caching() else {
        return;
    };
    core.prefetch.drop_videos(|address| {
        owner.is_none_or(|owner| {
            key_of(&core, address)
                .and_then(|key| path_of(&core, &key))
                .is_some_and(|file| name_of(&file) == Some(owner))
        })
    });
}

/// Stops all work for the video at `address` and deletes its files:
/// `{"code":0,"key":…,"removed":[names]}`, else a refusal. An address that is
/// not cached removes nothing.
pub(crate) fn remove_url(address: &str) -> String {
    catch_unwind(AssertUnwindSafe(|| {
        let (core, key, name) = match video(address) {
            Ok(video) => video,
            Err(refusal) => return refusal,
        };
        // Prefetch first, so that its job starts nothing that is taken away.
        core.prefetch
            .drop_videos(|other| key_of(&core, other).as_deref() == Some(key.as_str()));
        dto::removed(&key, &delete(&core, address, name))
    }))
    .unwrap_or_else(|_| error::bad_argument())
}

/// Deletes the video called `name` and what belongs to it; the names deleted.
fn delete(core: &Core, address: &str, name: String) -> Vec<String> {
    let Some(cache) = &core.cache else {
        return Vec::new();
    };
    // Read before anything is deleted: the stored playlists say what is theirs.
    let (mut files, mut videos) = stored(core, address, &name);
    videos.insert(name.clone());
    // From here no write begun for these videos takes place.
    for video in &videos {
        files.extend(journal().cancel_names(video, true));
    }
    core.flights
        .stop(|file| files.contains(&cache_name::whole_of(file)));
    // Parts are kept under their own names.
    for entry in fs::read_dir(&cache.folder).into_iter().flatten().flatten() {
        let found = entry.file_name().to_string_lossy().into_owned();
        if files.contains(&cache_name::whole_of(&found)) {
            files.insert(found);
        }
    }
    let gone = playlists_going(core, &name, &files);
    // Whether another video lists the file too: it then stays.
    let shared = |file: &str| {
        let whole = cache_name::whole_of(file);
        let key = cache_name::key_in(&whole).unwrap_or_default();
        !gone.contains(key) && core.names.used_elsewhere(key, &gone)
    };
    let mut removed = BTreeSet::new();
    let index = the_index();
    if let Some(index) = &index {
        index.part_with(&name, shared);
        removed.extend(index.remove(&name, &[]));
        for video in videos.iter().chain(&files) {
            if cache_name::key_in(video).is_some_and(|key| gone.contains(key)) {
                index.part_with(video, shared);
                removed.extend(index.remove(video, &[]));
            }
        }
    }
    for file in files {
        if shared(&file) {
            continue;
        }
        let path = cache.folder.join(&file);
        match index
            .as_ref()
            .and_then(|index| Some((index, index.owner_of(&file)?)))
        {
            // A file nobody listed is not another video's.
            Some((index, owner)) if index.is_loose(&owner) => {
                removed.extend(index.remove(&owner, &[]));
            }
            Some(_) => {}
            None if fs::remove_file(&path).is_ok() => {
                forget_total(&path);
                removed.insert(file);
            }
            None => {}
        }
    }
    removed.into_iter().collect()
}

/// The playlists that go with the video called `name`: itself, and those among
/// `files` that no stored playlist outside them lists. Their cache names.
fn playlists_going(core: &Core, name: &str, files: &BTreeSet<String>) -> BTreeSet<String> {
    let mut gone: BTreeSet<String> = cache_name::key_in(name)
        .map(String::from)
        .into_iter()
        .collect();
    loop {
        let more: Vec<String> = files
            .iter()
            .filter_map(|file| cache_name::key_in(file))
            .filter(|key| key.ends_with(".m3u8") && !gone.contains(*key))
            .filter(|key| !core.names.used_elsewhere(key, &gone))
            .map(String::from)
            .collect();
        if more.is_empty() {
            return gone;
        }
        gone.extend(more);
    }
}

/// The files of the video at `address` as its stored playlists tell them, and
/// which of them are playlists.
fn stored(core: &Core, address: &str, name: &str) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut files = BTreeSet::from([name.to_string()]);
    let mut playlists = BTreeSet::new();
    let Some(cache) = &core.cache else {
        return (files, playlists);
    };
    // each playlist with the address it is asked at and the one it is named by
    let asked = core.names.stable(address);
    let mut next = vec![(address.to_string(), asked, name.to_string())];
    while let Some((address, asked, name)) = next.pop() {
        if !name.ends_with(".m3u8") || !playlists.insert(name.clone()) {
            continue;
        }
        let body = fs::read(cache.folder.join(&name)).unwrap_or_default();
        let Some(text) = playlist_text(&body) else {
            continue;
        };
        let (text, moved) = from_store(text);
        let Some(base) = moved.or_else(|| cache_name::parse(&address)) else {
            continue;
        };
        let mut found = Vec::new();
        rewrite_collecting(&text, &base, (core.port, None), &mut found);
        let denylist = cache.denylist();
        let naming = Naming::of(&address, &asked, &base, &denylist);
        // Named as a request for this playlist would name them.
        let playlist = cache_name::key_in(&name).unwrap_or_default();
        let named = core.names.of(&found, &naming, &denylist, playlist);
        for (listed, by, key) in named {
            let file = path_of(core, &key);
            if let Some(file) = file.as_deref().and_then(name_of) {
                files.insert(file.to_string());
                next.push((listed, by, file.to_string()));
            }
        }
    }
    (files, playlists)
}
