//! Answers a request for anything but a playlist.

use std::path::PathBuf;
use std::sync::Arc;

use http_body_util::{BodyExt, Limited};
use hyper::header::{
    ACCEPT_RANGES, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use hyper::{HeaderMap, Method, Response};
use tokio::sync::watch;

use super::disk::{held, name_of, Wanted};
use super::fetch::{fetch, follow, Listed, Progress};
use super::range::{is_mp4, mp4_range};
use crate::cache_name;
use crate::origin::OriginError;
use crate::server::{self, Body, Core};

/// Answers a request for anything but a playlist.
pub(crate) async fn answer(
    core: Arc<Core>,
    method: Method,
    address: String,
    file: Option<PathBuf>,
    headers: HeaderMap,
    request: u64,
) -> Response<Body> {
    let kind = content_type(&address, core.names.in_fmp4(&address));
    let mut headers = headers;
    if method == Method::GET && file.is_some() && is_mp4(&core, &address) {
        // An MP4 is kept whole: a range is cut from the file, never fetched.
        if let Some(range) = headers.remove(RANGE) {
            let whole = file.unwrap_or_default();
            return mp4_range(core, address, whole, headers, request, range, kind).await;
        }
    }
    let Some(whole) = file else {
        return pass_through(&core, method, &address, headers, kind).await;
    };
    let part = match headers.get(RANGE) {
        None => None,
        // An open range, several ranges and anything unreadable are the
        // origin's to answer, and nothing of the answer is kept.
        Some(range) => match range
            .to_str()
            .ok()
            .and_then(|range| cache_name::part_of(&whole, range))
        {
            Some(part) => Some(part),
            None => return pass_through(&core, method, &address, headers, kind).await,
        },
    };
    let wanted = Wanted { whole, part };
    if method != Method::GET {
        return match wanted.on_disk(kind) {
            Some(found) => found.response,
            None => pass_through(&core, method, &address, headers, kind).await,
        };
    }

    let progress = {
        // One lock over the look-up, the disk and the start: a request sees
        // either the download or the file it leaves behind.
        let mut flights = core.flights.lock();
        match flights.get(wanted.file()) {
            Some(progress) => progress.clone(),
            None => {
                if let Some(found) = wanted.on_disk(kind) {
                    let mut hold = None;
                    if let Some(name) = name_of(&found.file) {
                        core.journal.found(name, found.bytes, found.total);
                        hold = core.journal.hold_file(name);
                    }
                    // The video is in use while the file is being read out.
                    return match hold {
                        Some(hold) => held(found.response, hold),
                        None => found.response,
                    };
                }
                let (sender, receiver) = watch::channel(Progress::default());
                flights.insert(wanted.file().to_path_buf(), receiver.clone());
                let listed = Listed {
                    core: Arc::clone(&core),
                    file: wanted.file().to_path_buf(),
                    writing: name_of(wanted.file()).map(|name| core.journal.download(name)),
                };
                tokio::spawn(fetch(
                    listed,
                    wanted.part,
                    address,
                    headers,
                    sender,
                    request,
                ));
                receiver
            }
        }
    };
    follow(progress, kind).await
}

/// The origin's answer as it arrives; nothing is kept.
pub(super) async fn pass_through(
    core: &Core,
    method: Method,
    address: &str,
    headers: HeaderMap,
    kind: &'static str,
) -> Response<Body> {
    let answer = match core.origin.request(method, address, headers).await {
        Ok(answer) if answer.status().is_success() => answer,
        Ok(answer) => return server::origin_error(answer.status()),
        Err(error) => return server::refused(error),
    };
    let limit = core.origin.file_limit();
    if too_large(&answer, limit) {
        return server::refused(OriginError::TooLarge);
    }
    let (head, body) = hyper::http::Response::<reqwest::Body>::from(answer).into_parts();
    let limit = usize::try_from(limit).unwrap_or(usize::MAX);
    let mut response = Response::new(Limited::new(body, limit).boxed_unsync());
    *response.status_mut() = head.status;
    for name in [
        CONTENT_LENGTH,
        CONTENT_RANGE,
        ACCEPT_RANGES,
        CONTENT_ENCODING,
    ] {
        if let Some(value) = head.headers.get(&name) {
            response.headers_mut().insert(name, value.clone());
        }
    }
    server::set(&mut response, CONTENT_TYPE, kind);
    response
}

/// Whether the origin says its answer is a web page or other text.
pub(super) fn is_page(answer: &reqwest::Response) -> bool {
    let kind = answer.headers().get(CONTENT_TYPE);
    kind.and_then(|value| value.to_str().ok())
        .is_some_and(|kind| kind.trim().to_ascii_lowercase().starts_with("text/"))
}

/// Whether the origin says its answer is longer than `limit`.
pub(super) fn too_large(answer: &reqwest::Response, limit: u64) -> bool {
    // The header, not the body's size hint: a HEAD answer has no body.
    let announced = answer.headers().get(CONTENT_LENGTH);
    let announced = announced.and_then(|value| value.to_str().ok()?.parse::<u64>().ok());
    announced.is_some_and(|announced| announced > limit)
}

/// The type of a file, judged by its address and, where that says nothing, by
/// the playlist that listed it: origins often say less.
pub(super) fn content_type(address: &str, fmp4: bool) -> &'static str {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    match extension.to_ascii_lowercase().as_str() {
        "m4s" | "mp4" | "m4v" | "cmfv" => "video/mp4",
        "m4a" | "cmfa" => "audio/mp4",
        "aac" => "audio/aac",
        "vtt" => "text/vtt",
        "ts" => "video/mp2t",
        // A file of a playlist with an `EXT-X-MAP`.
        _ if fmp4 => "video/mp4",
        // What the JavaScript proxy says for every segment.
        _ => "video/mp2t",
    }
}
