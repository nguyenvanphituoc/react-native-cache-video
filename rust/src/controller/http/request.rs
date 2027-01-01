//! One request: its checks, its address and the answer it gets.

use std::convert::Infallible;
use std::sync::Arc;

use hyper::body::Incoming;
use hyper::header::{
    HeaderName, HeaderValue, ACCEPT_ENCODING, ALLOW, CONNECTION, CONTENT_LENGTH, EXPECT, HOST,
    IF_MATCH, IF_MODIFIED_SINCE, IF_NONE_MATCH, IF_RANGE, IF_UNMODIFIED_SINCE, PROXY_AUTHENTICATE,
    PROXY_AUTHORIZATION, RANGE, TE, TRAILER, TRANSFER_ENCODING, UPGRADE,
};
use hyper::{HeaderMap, Method, Request, Response, StatusCode};
use reqwest::Url;
use tokio::sync::watch;

use super::accept::{caught, until_stopped};
use super::{media, playlist};
use crate::model::download::Wanted;
use crate::model::log_ring as log;
use crate::model::origin::{self, OriginError};
use crate::model::policy::{self, cache_name};
use crate::model::{Core, ORIGIN_PARAMETER, SECRET_PARAMETER};
use crate::view::http::{refused, set, text, Body};

/// One request: always an answer, also when the server stops or the work for it
/// panics.
pub(super) async fn respond(
    core: Arc<Core>,
    mut stop: watch::Receiver<bool>,
    request: Request<Incoming>,
) -> Result<Response<Body>, Infallible> {
    let id = log::next_request();
    let started = std::time::Instant::now();
    let resource = origin_address(request.uri()).map_or_else(String::new, |a| log::resource(&a));
    let seen = std::sync::Mutex::new(None);
    let response = match until_stopped(&mut stop, caught(answer(core, request, id, &seen))).await {
        Some(Some(response)) => response,
        Some(None) => text(
            StatusCode::INTERNAL_SERVER_ERROR,
            "rncv-core: request failed",
        ),
        None => text(StatusCode::SERVICE_UNAVAILABLE, "rncv-core: server stopped"),
    };
    let status = response.status();
    let failed = status.is_client_error() || status.is_server_error();
    let bytes = response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|length| length.to_str().ok())
        .and_then(|length| length.parse::<u64>().ok())
        .unwrap_or(0);
    let looked = seen
        .lock()
        .ok()
        .and_then(|seen| seen.clone())
        .map_or_else(String::new, |(key, hit): (String, bool)| {
            format!(",\"key\":\"{key}\",\"hit\":{hit}")
        });
    log::write(
        if failed { "error" } else { "info" },
        "request",
        &format!(
            ",\"requestId\":{id},\"status\":{},\"resource\":\"{resource}\"{looked},\"bytes\":{bytes},\"ms\":{}",
            status.as_u16(),
            started.elapsed().as_millis()
        ),
    );
    Ok(response)
}

/// What a request looked up: the cache key and whether its file was on disk.
type Seen = std::sync::Mutex<Option<(String, bool)>>;

async fn answer(
    core: Arc<Core>,
    request: Request<Incoming>,
    id: u64,
    seen: &Seen,
) -> Response<Body> {
    // Before anything else: a stranger learns and causes nothing.
    if let Some(secret) = &core.secret {
        if !carries(request.uri(), secret) {
            return text(StatusCode::FORBIDDEN, "rncv-core: secret refused");
        }
    }
    let method = request.method().clone();
    if method != Method::GET && method != Method::HEAD {
        let mut response = text(StatusCode::METHOD_NOT_ALLOWED, "");
        set(&mut response, ALLOW, "GET, HEAD");
        return response;
    }
    let address = origin_address(request.uri()).filter(|a| origin::is_web_address(a));
    let Some(address) = address else {
        return refused(OriginError::BadAddress);
    };
    // No cache key: nothing is fetched and nothing written.
    let denylist = core.cache.as_ref().map(|cache| cache.denylist());
    let name = core
        .names
        .get(&address)
        .or_else(|| cache_name::file_name(&address, &denylist.unwrap_or_default()));
    let (Some(name), Some(url)) = (name, cache_name::parse(&address)) else {
        return refused(OriginError::BadAddress);
    };
    // Nothing else is asked of an origin, unless a playlist served here lists
    // it; what is kept already is still served.
    if !policy::is_video_or_part(&address)
        && !core.names.listed(&address)
        && !kept(&core, &name, request.headers())
    {
        return text(StatusCode::UNSUPPORTED_MEDIA_TYPE, policy::UNSUPPORTED);
    }
    let hit = core.cache.as_ref().is_some_and(|cache| {
        cache_name::file_in(&cache.folder, &name)
            .metadata()
            .is_ok_and(|about| about.is_file() && about.len() > 0)
    });
    if let Ok(mut seen) = seen.lock() {
        *seen = Some((name.clone(), hit));
    }
    let headers = forwarded(request.headers());
    if cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8") {
        let _live = (method == Method::GET).then(|| core.players.enter());
        playlist::answer(&core, &address, &url, &name, headers).await
    } else {
        let file = core
            .cache
            .as_ref()
            .map(|cache| cache_name::file_in(&cache.folder, &name));
        media::answer(Arc::clone(&core), method, address, file, headers, id).await
    }
}

/// Whether the file that would answer is on disk: the whole one, or the part
/// that the range names.
fn kept(core: &Core, name: &str, headers: &HeaderMap) -> bool {
    core.cache.as_ref().is_some_and(|cache| {
        let whole = cache_name::file_in(&cache.folder, name);
        let range = headers.get(RANGE).and_then(|range| range.to_str().ok());
        let part = range.and_then(|range| cache_name::part_of(&whole, range));
        Wanted { whole, part }.on_disk().is_some()
    })
}

/// The origin parameter, percent-decoded once.
fn origin_address(target: &hyper::Uri) -> Option<String> {
    parameter(target, ORIGIN_PARAMETER).into_iter().next()
}

/// Every value of the query parameter `name`, percent-decoded once.
fn parameter(target: &hyper::Uri, name: &str) -> Vec<String> {
    let url = target
        .path_and_query()
        .and_then(|target| Url::parse(&format!("http://127.0.0.1{}", target.as_str())).ok());
    url.map_or_else(Vec::new, |url| {
        url.query_pairs()
            .filter(|(key, _)| key == name)
            .map(|(_, value)| value.into_owned())
            .collect()
    })
}

/// `true` when the request names `secret` once and nothing else as the secret.
/// The comparison takes the same time wherever the first difference is.
fn carries(target: &hyper::Uri, secret: &str) -> bool {
    let [given] = &parameter(target, SECRET_PARAMETER)[..] else {
        return false;
    };
    given.len() == secret.len()
        && given
            .bytes()
            .zip(secret.bytes())
            .fold(0, |differences, (a, b)| differences | (a ^ b))
            == 0
}

/// The player's headers for the origin: none that belongs to the connection
/// with the player, none that would make the answer less than the file.
fn forwarded(player: &HeaderMap) -> HeaderMap {
    let mut headers = player.clone();
    let named: Vec<HeaderName> = player
        .get_all(CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    let own = [
        HOST,
        CONNECTION,
        CONTENT_LENGTH,
        EXPECT,
        PROXY_AUTHENTICATE,
        PROXY_AUTHORIZATION,
        TE,
        TRAILER,
        TRANSFER_ENCODING,
        UPGRADE,
        IF_MATCH,
        IF_MODIFIED_SINCE,
        IF_NONE_MATCH,
        IF_RANGE,
        IF_UNMODIFIED_SINCE,
        HeaderName::from_static("keep-alive"),
        HeaderName::from_static("proxy-connection"),
    ];
    for name in own.into_iter().chain(named) {
        headers.remove(name);
    }
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    headers
}
