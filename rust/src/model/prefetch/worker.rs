//! The download of one video: its file, or its playlist and what it lists.

use std::collections::HashSet;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use tokio::task::JoinSet;

use super::{FILES_AT_ONCE, MAX_DEPTH, MAX_FILES};
use crate::model::origin;
use crate::model::policy::{
    self,
    cache_name::{self, Address},
};
use crate::model::{Core, ORIGIN_PARAMETER};

pub(crate) struct Failure {
    pub reason: &'static str,
    pub status: u16,
}

impl Failure {
    pub fn of(reason: &'static str) -> Self {
        Self { reason, status: 0 }
    }
}

/// One address of a video, as the cache names it.
pub(crate) struct Target {
    pub address: String,
    pub url: Address,
    pub name: String,
    pub file: PathBuf,
    pub playlist: bool,
}

/// Asks for one address the way a player's request does, and reads the answer
/// to its end: the text of a playlist comes back, a file brings nothing. The
/// controller gives it, so that prefetch and playback take one path.
pub(crate) type Fetch =
    fn(Arc<Core>, Target) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, Failure>> + Send>>;

/// Downloads the video at `address`: the file, or the playlist and what it lists,
/// with the first `segments` of its segments. What a playlist lists is fetched
/// `FILES_AT_ONCE` at a time, the first ones first; the playlists those list
/// follow when the level is done. A file that fails does not stop the others.
/// Returns the files brought, or the first failure.
pub(super) async fn video(
    core: Arc<Core>,
    address: String,
    segments: usize,
) -> Result<Vec<PathBuf>, Failure> {
    if origin::is_web_address(&address) && !policy::is_video(&address) {
        return Err(Failure::of("unsupported"));
    }
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut failed = None;
    let mut level = vec![address];
    for depth in 0..=MAX_DEPTH {
        level.retain(|address| seen.len() <= MAX_FILES && seen.insert(address.clone()));
        if level.is_empty() {
            break;
        }
        let mut listed: Vec<Vec<String>> = vec![Vec::new(); level.len()];
        let mut jobs = JoinSet::new();
        let mut next = 0;
        while next < level.len() || !jobs.is_empty() {
            while next < level.len() && jobs.len() < FILES_AT_ONCE {
                let (core, address, at) = (Arc::clone(&core), level[next].clone(), next);
                jobs.spawn(async move { (at, file(&core, &address, segments).await) });
                next += 1;
            }
            match jobs.join_next().await {
                Some(Ok((at, Ok((file, found))))) => {
                    files.push(file);
                    listed[at] = found;
                }
                Some(Ok((_, Err(failure)))) => failed = failed.or(Some(failure)),
                Some(Err(_)) => failed = failed.or(Some(Failure::of("panic"))),
                None => {}
            }
        }
        level = if depth < MAX_DEPTH {
            listed.into_iter().flatten().collect()
        } else {
            Vec::new()
        };
    }
    match failed {
        Some(failure) => Err(failure),
        None => Ok(files),
    }
}

/// Fetches one address, once no player is downloading, and returns its file and
/// the addresses it lists when it is a playlist.
async fn file(
    core: &Arc<Core>,
    address: &str,
    segments: usize,
) -> Result<(PathBuf, Vec<String>), Failure> {
    core.players.gone().await;
    core.prefetch.resumed().await;
    let Some(cache) = core.cache.as_ref() else {
        return Err(Failure::of("no-cache"));
    };
    if !origin::is_web_address(address) {
        return Err(Failure::of("bad-address"));
    }
    let name = core
        .names
        .get(address)
        .or_else(|| cache_name::file_name(address, &cache.denylist()));
    let (Some(name), Some(url)) = (name, cache_name::parse(address)) else {
        return Err(Failure::of("no-key"));
    };
    let path = cache_name::file_in(&cache.folder, &name);
    let playlist = cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8");
    if !playlist
        && path
            .metadata()
            .is_ok_and(|about| about.is_file() && about.len() > 0)
    {
        return Ok((path, Vec::new()));
    }
    let target = Target {
        address: address.to_string(),
        url,
        name,
        file: path.clone(),
        playlist,
    };
    let bytes = (core.prefetch.fetch)(Arc::clone(core), target).await?;
    if !playlist {
        return Ok((path, Vec::new()));
    }
    let found = String::from_utf8(bytes)
        .map(|text| listed(&text, segments))
        .unwrap_or_default();
    Ok((path, found))
}

/// The origin addresses to fetch of a playlist as the server served it: of a
/// master playlist the first variant, else the first `segments` segments and
/// what the tags before each of them name (a map, a key).
fn listed(text: &str, segments: usize) -> Vec<String> {
    let mut master = false;
    let mut variant = false;
    let mut first_variant = None;
    let mut found = Vec::new();
    let mut tagged = Vec::new();
    let (mut taken, mut cut) = (0, false);
    for line in text.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if line.starts_with('#') {
            if line.starts_with("#EXT-X-STREAM-INF") {
                (master, variant) = (true, true);
                continue;
            }
            let mut rest = line;
            while let Some(at) = rest.find("URI=\"") {
                rest = &rest[at + 5..];
                let Some(end) = rest.find('"') else {
                    break;
                };
                tagged.extend(origin_of(&rest[..end]));
                rest = &rest[end..];
            }
        } else if let Some(address) = origin_of(line) {
            if variant {
                first_variant = first_variant.or(Some(address));
                variant = false;
            } else if taken == segments {
                cut = true;
                break;
            } else {
                found.append(&mut tagged);
                found.push(address);
                taken += 1;
            }
        }
    }
    // The map comes also when no segment is asked for.
    if !cut || taken == 0 {
        found.append(&mut tagged);
    }
    if master {
        first_variant.into_iter().collect()
    } else {
        found
    }
}

/// The origin address a served address stands for.
fn origin_of(served: &str) -> Option<String> {
    reqwest::Url::parse(served)
        .ok()?
        .query_pairs()
        .find(|(name, _)| name == ORIGIN_PARAMETER)
        .map(|(_, value)| value.into_owned())
}
