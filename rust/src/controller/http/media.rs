//! Answers a request for anything but a playlist: from disk, else from the one
//! download of that file, else straight from the origin.

use std::io::{Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use http_body_util::BodyExt;
use hyper::header::{HeaderValue, CONTENT_TYPE, RANGE};
use hyper::{HeaderMap, Method, Response, StatusCode};
use tokio::sync::watch;

use crate::model::download::{
    fetch, is_mp4, name_of, open, parse_range, span, too_large, Found, Listed, Progress, Wanted,
};
use crate::model::origin::OriginError;
use crate::model::policy::cache_name;
use crate::model::Core;
use crate::view::http::media::{
    content_type, follow, from_file, held, partial, relayed, slice, stored, unsatisfiable,
};
use crate::view::http::{full, origin_error, refused, set, text, Body};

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
        return match wanted.on_disk() {
            Some(found) => stored(found.handle, found.bytes, found.span, kind),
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
                if let Some(found) = wanted.on_disk() {
                    return read_out(&core, found, kind);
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

/// The answer from what was found on disk, told to the journal.
fn read_out(core: &Core, found: Found, kind: &'static str) -> Response<Body> {
    let response = stored(found.handle, found.bytes, found.span, kind);
    let mut hold = None;
    if let Some(name) = name_of(&found.file) {
        core.journal.found(name, found.bytes, found.total);
        hold = core.journal.hold_file(name);
    }
    // The video is in use while the file is being read out.
    match hold {
        Some(hold) => held(response, hold),
        None => response,
    }
}

/// The origin's answer as it arrives; nothing is kept.
async fn pass_through(
    core: &Core,
    method: Method,
    address: &str,
    headers: HeaderMap,
    kind: &'static str,
) -> Response<Body> {
    let answer = match core.origin.request(method, address, headers).await {
        Ok(answer) if answer.status().is_success() => answer,
        Ok(answer) => return origin_error(answer.status()),
        Err(error) => return refused(error),
    };
    let limit = core.origin.file_limit();
    if too_large(&answer, limit) {
        return refused(OriginError::TooLarge);
    }
    relayed(answer, limit, kind)
}

/// A range of an MP4: the file is downloaded whole, once, and the range is
/// cut from it; the origin never sees the range.
async fn mp4_range(
    core: Arc<Core>,
    address: String,
    whole: PathBuf,
    headers: HeaderMap,
    request: u64,
    range: HeaderValue,
    kind: &'static str,
) -> Response<Body> {
    let asked = parse_range(&range);
    if let Some((mut file, size)) = open(&whole) {
        if let Some(name) = name_of(&whole) {
            core.journal.found(name, size, None);
        }
        let hold = name_of(&whole).and_then(|name| core.journal.hold_file(name));
        let response = match span(&asked, size) {
            Err(()) => unsatisfiable(size),
            Ok(None) => from_file(file, size, kind),
            Ok(Some((first, last))) => match file.seek(SeekFrom::Start(first)) {
                Ok(_) => partial(file, first, last, size, kind),
                Err(_) => text(StatusCode::INTERNAL_SERVER_ERROR, "rncv-core: read failed"),
            },
        };
        return match hold {
            Some(hold) => held(response, hold),
            None => response,
        };
    }
    let fetched = Box::pin(answer(
        Arc::clone(&core),
        Method::GET,
        address,
        Some(whole),
        headers,
        request,
    ))
    .await;
    if !fetched.status().is_success() {
        return fetched;
    }
    let Ok(body) = fetched.into_body().collect().await else {
        return text(StatusCode::BAD_GATEWAY, "rncv-core: origin cut off");
    };
    let body = body.to_bytes();
    let size = body.len() as u64;
    let mut response = match span(&asked, size) {
        Err(()) => return unsatisfiable(size),
        Ok(None) => full(body),
        Ok(Some((first, last))) => slice(body, first, last),
    };
    set(&mut response, CONTENT_TYPE, kind);
    response
}
