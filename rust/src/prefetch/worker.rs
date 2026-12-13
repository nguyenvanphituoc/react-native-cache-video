//! The download of one video: its file, or its playlist and what it lists.

use std::collections::HashSet;
use std::sync::Arc;

use http_body_util::BodyExt;
use hyper::header::{HeaderValue, ACCEPT_ENCODING};
use hyper::{HeaderMap, Method};
use tokio::task::JoinSet;

use super::{FILES_AT_ONCE, MAX_DEPTH, MAX_FILES};
use crate::cache_name;
use crate::download;
use crate::log;
use crate::origin;
use crate::playlist;
use crate::server::{Core, ORIGIN_PARAMETER};

pub(super) struct Failure {
    pub(super) reason: &'static str,
    pub(super) status: u16,
}

impl Failure {
    pub(super) fn of(reason: &'static str) -> Self {
        Self { reason, status: 0 }
    }
}

/// Downloads the video at `address`: the file, or the playlist and what it lists.
/// What a playlist lists is fetched `FILES_AT_ONCE` at a time, the first ones
/// first; the playlists those list follow when the level is done.
pub(super) async fn video(core: &Arc<Core>, address: &str) -> Result<(), Failure> {
    let mut seen = HashSet::new();
    let mut level = vec![address.to_string()];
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
                let (core, address, at) = (Arc::clone(core), level[next].clone(), next);
                jobs.spawn(async move { (at, file(&core, &address).await) });
                next += 1;
            }
            match jobs.join_next().await {
                Some(Ok((at, Ok(found)))) => listed[at] = found,
                Some(Ok((_, Err(failure)))) => return Err(failure),
                Some(Err(_)) => return Err(Failure::of("panic")),
                None => {}
            }
        }
        level = if depth < MAX_DEPTH {
            listed.into_iter().flatten().collect()
        } else {
            Vec::new()
        };
    }
    Ok(())
}

/// Fetches one address, and returns the addresses it lists when it is a playlist.
async fn file(core: &Arc<Core>, address: &str) -> Result<Vec<String>, Failure> {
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
        .or_else(|| cache_name::file_name(address, &cache.denylist));
    let (Some(name), Some(url)) = (name, cache_name::parse(address)) else {
        return Err(Failure::of("no-key"));
    };
    let path = cache_name::file_in(&cache.folder, &name);
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    let playlist = cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8");
    if !playlist
        && path
            .metadata()
            .is_ok_and(|about| about.is_file() && about.len() > 0)
    {
        return Ok(Vec::new());
    }
    let response = if playlist {
        playlist::answer(core, address, &url, &name, headers).await
    } else {
        let request = log::next_request();
        download::answer(
            Arc::clone(core),
            Method::GET,
            address.to_string(),
            Some(path),
            headers,
            request,
        )
        .await
    };
    let status = response.status();
    if !status.is_success() {
        return Err(Failure {
            reason: "origin-status",
            status: status.as_u16(),
        });
    }
    let mut body = response.into_body();
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| Failure::of("cut-off"))?;
        // Only a playlist is read; the bytes of a file are not kept in memory.
        if playlist {
            if let Some(data) = frame.data_ref() {
                bytes.extend_from_slice(data);
            }
        }
    }
    if !playlist {
        return Ok(Vec::new());
    }
    Ok(String::from_utf8(bytes)
        .map(|text| listed(&text))
        .unwrap_or_default())
}

/// The origin addresses in a playlist as the server served it.
fn listed(text: &str) -> Vec<String> {
    let mut master = false;
    let mut variant = false;
    let mut first_variant = None;
    let mut found = Vec::new();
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
                found.extend(origin_of(&rest[..end]));
                rest = &rest[end..];
            }
        } else if let Some(address) = origin_of(line) {
            if variant {
                first_variant = first_variant.or(Some(address));
                variant = false;
            } else {
                found.push(address);
            }
        }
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
