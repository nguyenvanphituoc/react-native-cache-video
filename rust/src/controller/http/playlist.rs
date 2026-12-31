//! Playlists. The file on disk holds the origin's own text, so it fits any
//! port and secret; addresses are rewritten each time it is served.

use hyper::body::Bytes;
use hyper::header::RANGE;
use hyper::{HeaderMap, Method, Response, StatusCode};

use crate::model::download::{name_of, store, Answered};
use crate::model::origin::OriginError;
use crate::model::playlist::{listed, playlist_text};
use crate::model::policy::cache_name::{self, Address};
use crate::model::registry::Writing;
use crate::model::Core;
use crate::view::http::playlist::{rewrite_collecting, served, unchanged};
use crate::view::http::{origin_error, refused, text, Body};

/// A playlist is held whole to be rewritten, so it has a limit of its own.
const PLAYLIST_LIMIT: usize = 8 * 1024 * 1024;

/// Answers a request for the playlist at `address`, cached under `name`. When
/// the origin gives no playlist, a stored copy serves.
pub(crate) async fn answer(
    core: &Core,
    address: &str,
    base: &Address,
    name: &str,
    mut headers: HeaderMap,
) -> Response<Body> {
    // The whole playlist is needed to rewrite and to keep it.
    headers.remove(RANGE);
    let file = core
        .cache
        .as_ref()
        .map(|cache| cache_name::file_in(&cache.folder, name));
    // Taken before the origin is asked: a cancel from here on voids the write.
    let writing = file
        .as_deref()
        .and_then(name_of)
        .map(|name| core.journal.playlist(name));

    let failure = match core.origin.request(Method::GET, address, headers).await {
        Ok(answer) if answer.status().is_success() => {
            let answered = Answered::of(&answer);
            match whole_body(answer).await {
                Ok(body) => {
                    let Some(text) = playlist_text(&body) else {
                        return unchanged(&answered, body);
                    };
                    if let (Some(file), Some(writing)) = (&file, &writing) {
                        let length = body.len() as u64;
                        // A playlist that cannot be written is still served.
                        writing.fresh(length, || {
                            answered.is_whole_file(length) && store(file, &body)
                        });
                    }
                    return rewritten(core, text, base, writing.as_ref());
                }
                Err(failure) => failure,
            }
        }
        Ok(answer) => origin_error(answer.status()),
        Err(error) => refused(error),
    };

    let stored = file.and_then(|file| std::fs::read(file).ok());
    match stored.as_deref().and_then(playlist_text) {
        Some(text) => {
            if let Some(writing) = &writing {
                writing.stale(text.len() as u64);
            }
            rewritten(core, text, base, writing.as_ref())
        }
        None => {
            if let Some(writing) = &writing {
                writing.failed();
            }
            failure
        }
    }
}

/// The body of a playlist answer, or why there is none.
async fn whole_body(mut answer: reqwest::Response) -> Result<Bytes, Response<Body>> {
    let announced = answer.content_length().unwrap_or(0);
    if announced > PLAYLIST_LIMIT as u64 {
        return Err(refused(OriginError::TooLarge));
    }
    let mut body = Vec::with_capacity(announced as usize);
    loop {
        match answer.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= PLAYLIST_LIMIT => {
                body.extend_from_slice(&chunk)
            }
            Ok(Some(_)) => return Err(refused(OriginError::TooLarge)),
            Ok(None) => return Ok(body.into()),
            Err(_) => return Err(text(StatusCode::BAD_GATEWAY, "rncv-core: origin cut off")),
        }
    }
}

/// The playlist pointed at this server, with what it lists taken note of.
fn rewritten(core: &Core, text: &str, base: &Address, writing: Option<&Writing>) -> Response<Body> {
    let mut found = Vec::new();
    let server = (core.port, core.secret.as_deref());
    let body = rewrite_collecting(text, base, server, &mut found);
    if let Some(cache) = &core.cache {
        let fmp4 = text.lines().any(|line| line.starts_with("#EXT-X-MAP:"));
        core.names.learn(&found, base, &cache.denylist(), fmp4);
        if let Some(writing) = writing {
            writing.lists(listed(core, &found, cache));
        }
    }
    served(body)
}
