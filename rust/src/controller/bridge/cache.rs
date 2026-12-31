//! Asking whether a video is cached, and removing one, by its address.

use std::collections::BTreeSet;
use std::fs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::PathBuf;
use std::sync::Arc;

use super::indexing::the_index;
use super::server::{journal, running};
use crate::model::download::{forget_total, name_of};
use crate::model::origin;
use crate::model::playlist::{playlist_text, Names};
use crate::model::policy::{self, cache_name};
use crate::model::Core;
use crate::view::dto::{cache as dto, error};
use crate::view::http::playlist::rewrite_collecting;

/// A longer address could not be asked of the server either.
const MAX_ADDRESS: usize = 32 * 1024;

/// A video the app named: the caching server's state, the key of its address
/// and the name of its main file; or the answer that refuses it.
fn video(address: &str) -> Result<(Arc<Core>, String, String), String> {
    if address.len() > MAX_ADDRESS {
        return Err(error::bad_argument());
    }
    if !origin::is_web_address(address) {
        return Err(error::no_key());
    }
    if !policy::is_video(address) {
        return Err(error::unsupported());
    }
    // The server is let go at once: what follows may take long.
    let core = running()
        .as_ref()
        .filter(|server| server.is_caching())
        .map(|server| Arc::clone(server.core()))
        .ok_or_else(error::no_server)?;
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
    videos.insert(name);
    // From here no write begun for these videos takes place.
    for video in &videos {
        files.extend(journal().cancel_names(video, true));
    }
    core.flights
        .stop(|file| files.contains(&cache_name::whole_of(file)));
    let mut removed = BTreeSet::new();
    let index = the_index();
    if let Some(index) = &index {
        for video in &videos {
            removed.extend(index.remove(video, &[]));
        }
    }
    // Parts are kept under their own names.
    for entry in fs::read_dir(&cache.folder).into_iter().flatten().flatten() {
        let found = entry.file_name().to_string_lossy().into_owned();
        if files.contains(&cache_name::whole_of(&found)) {
            files.insert(found);
        }
    }
    for file in files {
        // What another video lists too stays with it.
        let shared = index.as_ref().and_then(|index| index.owner_of(&file));
        let path = cache.folder.join(&file);
        if shared.is_none() && fs::remove_file(&path).is_ok() {
            forget_total(&path);
            removed.insert(file);
        }
    }
    removed.into_iter().collect()
}

/// The files of the video at `address` as its stored playlists tell them, and
/// which of them are playlists.
fn stored(core: &Core, address: &str, name: &str) -> (BTreeSet<String>, BTreeSet<String>) {
    let mut files = BTreeSet::from([name.to_string()]);
    let mut playlists = BTreeSet::new();
    let Some(cache) = &core.cache else {
        return (files, playlists);
    };
    let mut next = vec![(address.to_string(), name.to_string())];
    while let Some((address, name)) = next.pop() {
        if !name.ends_with(".m3u8") || !playlists.insert(name.clone()) {
            continue;
        }
        let body = fs::read(cache.folder.join(&name)).unwrap_or_default();
        let (Some(text), Some(base)) = (playlist_text(&body), cache_name::parse(&address)) else {
            continue;
        };
        let mut found = Vec::new();
        rewrite_collecting(text, &base, (core.port, None), &mut found);
        // Named as they were when this playlist was served.
        let names = Names::default();
        names.learn(&found, &base, &cache.denylist(), false);
        for (_, listed) in found {
            let key = names.get(&listed).or_else(|| key_of(core, &listed));
            let file = key.and_then(|key| path_of(core, &key));
            if let Some(file) = file.as_deref().and_then(name_of) {
                files.insert(file.to_string());
                next.push((listed, file.to_string()));
            }
        }
    }
    (files, playlists)
}
