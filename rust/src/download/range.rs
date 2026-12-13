//! A range of an MP4: cut from the whole file, which is downloaded once.

use std::io::{Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use http_body_util::BodyExt;
use hyper::header::{HeaderValue, CONTENT_RANGE, CONTENT_TYPE};
use hyper::{HeaderMap, Method, Response, StatusCode};

use super::disk::{from_file, held, name_of, open, partial};
use super::serve::answer;
use crate::cache_name;
use crate::server::{self, Body, Core};

/// Whether `address` is a plain MP4 file and not a part of an HLS playlist.
pub(super) fn is_mp4(core: &Core, address: &str) -> bool {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    (extension.eq_ignore_ascii_case("mp4") || extension.eq_ignore_ascii_case("m4v"))
        && !core.names.in_fmp4(address)
}

/// What a `Range` header of an MP4 asks for, before the size is known.
pub(super) enum Asked {
    /// Not one readable range: the whole file is answered, with 200.
    Whole,
    From(u64, Option<u64>),
    Last(u64),
}

/// One `bytes=a-b`, `bytes=a-` or `bytes=-n`. Several ranges, a reversed one
/// and anything unreadable are `Whole`.
pub(super) fn parse_range(value: &HeaderValue) -> Asked {
    let spec = value
        .to_str()
        .ok()
        .and_then(|value| value.trim().strip_prefix("bytes="))
        .filter(|spec| !spec.contains(','))
        .and_then(|spec| spec.trim().split_once('-'));
    let number = |text: &str| {
        let text = text.trim();
        (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse::<u64>().ok())
            .flatten()
    };
    match spec {
        Some(("", last)) => number(last).map_or(Asked::Whole, Asked::Last),
        Some((first, "")) => number(first).map_or(Asked::Whole, |first| Asked::From(first, None)),
        Some((first, last)) => match (number(first), number(last)) {
            (Some(first), Some(last)) if first <= last => Asked::From(first, Some(last)),
            _ => Asked::Whole,
        },
        None => Asked::Whole,
    }
}

/// The bytes of a file of `size` bytes that `asked` names: `Ok(None)` is all
/// of it, `Err` is 416.
pub(super) fn span(asked: &Asked, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let (first, last) = match *asked {
        Asked::Whole => return Ok(None),
        Asked::From(first, last) => (first, last.unwrap_or(u64::MAX)),
        Asked::Last(0) => return Err(()),
        Asked::Last(count) => (size.saturating_sub(count), u64::MAX),
    };
    if first >= size {
        return Err(());
    }
    Ok(Some((first, last.min(size - 1))))
}

pub(super) fn unsatisfiable(size: u64) -> Response<Body> {
    let mut response = server::text(StatusCode::RANGE_NOT_SATISFIABLE, "");
    if let Ok(range) = HeaderValue::try_from(format!("bytes */{size}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// A range of an MP4: the file is downloaded whole, once, and the range is
/// cut from it; the origin never sees the range.
pub(super) async fn mp4_range(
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
                Err(_) => server::text(StatusCode::INTERNAL_SERVER_ERROR, "rncv-core: read failed"),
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
        return server::text(StatusCode::BAD_GATEWAY, "rncv-core: origin cut off");
    };
    let body = body.to_bytes();
    let size = body.len() as u64;
    let mut response = match span(&asked, size) {
        Err(()) => return unsatisfiable(size),
        Ok(None) => server::full(body),
        Ok(Some((first, last))) => {
            let mut response = server::full(body.slice(first as usize..=last as usize));
            *response.status_mut() = StatusCode::PARTIAL_CONTENT;
            if let Ok(range) = HeaderValue::try_from(format!("bytes {first}-{last}/{size}")) {
                response.headers_mut().insert(CONTENT_RANGE, range);
            }
            response
        }
    };
    server::set(&mut response, CONTENT_TYPE, kind);
    response
}
