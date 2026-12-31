//! Prefetch, for the app.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use http_body_util::BodyExt;
use hyper::header::{HeaderValue, ACCEPT_ENCODING};
use hyper::HeaderMap;

use super::server::running;
use crate::controller::http::{media, playlist, Server};
use crate::model::log_ring as log;
use crate::model::policy::keyrules;
use crate::model::prefetch::{Failure, Prefetch, Refused, Target, SEGMENT_FIELD};
use crate::model::Core;
use crate::view::dto::error;

/// The request a prefetched address makes, the same way a player's does. The
/// server hands it to the model's prefetch, which calls no controller itself.
pub(crate) fn warm(
    core: Arc<Core>,
    target: Target,
) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, Failure>> + Send>> {
    Box::pin(async move {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
        if !target.playlist {
            let request = log::next_request();
            media::warm(core, target.address, target.file, headers, request).await?;
            // The bytes of a file are not kept in memory.
            return Ok(Vec::new());
        }
        let Target {
            address, url, name, ..
        } = &target;
        let response = playlist::answer(&core, address, url, name, headers).await;
        let status = response.status();
        if !status.is_success() {
            return Err(Failure {
                reason: "origin-status",
                status: status.as_u16(),
            });
        }
        let body = response.into_body().collect().await;
        let body = body.map_err(|_| Failure::of("cut-off"))?;
        Ok(body.to_bytes().to_vec())
    })
}

/// The caching server's prefetch scheduler, run by `work`; a `no-server` answer
/// when no caching server runs. Never unwinds into the caller.
pub(super) fn with_prefetch(work: impl FnOnce(&Prefetch, &Server) -> String) -> String {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let running = running();
        match running.as_ref().filter(|server| server.is_caching()) {
            Some(server) => work(server.prefetch(), server),
            None => error::no_server(),
        }
    }))
    .unwrap_or_else(|_| error::bad_argument())
}

/// What prefetch brought is under other names now.
pub(super) fn forget_prefetched() {
    if let Some(server) = running().as_ref() {
        server.prefetch().forget_ended();
    }
}

/// Sets the prefetch window, the videos downloading at once and whether the
/// downloads go on in the background. `{"code":0}` or a refusal naming the field.
pub(crate) fn prefetch_configure(window: f64, concurrency: f64, background: bool) -> String {
    with_prefetch(
        |prefetch, _| match prefetch.configure(window, concurrency, background) {
            Ok(()) => "{\"code\":0}".to_string(),
            Err(refused) => error::bad_config(refused.field),
        },
    )
}

/// Sets the segments fetched of each video, given as the text of a number.
/// `{"code":0}`, or `bad-argument` for anything but a whole number from 0, and
/// the old count stays.
pub(crate) fn prefetch_segment_count(count: &str) -> String {
    let Ok(count) = count.trim().parse::<f64>() else {
        return error::bad_value(SEGMENT_FIELD);
    };
    with_prefetch(|prefetch, _| match prefetch.set_segment_count(count) {
        Ok(()) => "{\"code\":0}".to_string(),
        Err(refused) => error::bad_value(refused.field),
    })
}

/// Makes the first `window` of the addresses (a JSON array of strings) the
/// window. `{"code":0,"accepted":N}`.
pub(crate) fn prefetch_start(addresses: &str) -> String {
    take(addresses, Prefetch::start)
}

/// Downloads the addresses too, without changing the window.
/// `{"code":0,"accepted":N}`.
pub(crate) fn prefetch_add(addresses: &str) -> String {
    take(addresses, Prefetch::add)
}

fn take(
    addresses: &str,
    call: impl FnOnce(&Prefetch, &[String]) -> Result<usize, Refused>,
) -> String {
    let Some(addresses) = keyrules::string_list(addresses) else {
        return error::bad_argument();
    };
    with_prefetch(|prefetch, _| match call(prefetch, &addresses) {
        Ok(accepted) => format!("{{\"code\":0,\"accepted\":{accepted}}}"),
        Err(Refused::NoCache) => "{\"code\":-11,\"error\":\"no-cache\"}".to_string(),
    })
}

/// The app went to the background (or came back).
pub(crate) fn prefetch_app_state(in_background: bool) -> String {
    with_prefetch(|prefetch, _| {
        prefetch.set_in_background(in_background);
        "{\"code\":0}".to_string()
    })
}

/// `{"code":0,"queued":N,"active":N,"done":N,"failed":N,"paused":bool}`.
pub(crate) fn prefetch_status() -> String {
    with_prefetch(|prefetch, _| prefetch.status().json())
}
