//! A download in progress, and the readers that follow it.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hyper::body::Bytes;
use hyper::header::{HeaderValue, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use hyper::{HeaderMap, Method, Response, StatusCode};
use tokio::sync::watch;

use super::answered::Answered;
use super::disk::{name_of, temp_path};
use super::range::is_mp4;
use super::serve::{is_page, too_large};
use super::totals::{save_total, totals};
use crate::cache_name::Part;
use crate::log;
use crate::origin::OriginError;
use crate::registry::Writing;
use crate::server::{self, Body, Core};

/// One download, as its readers see it.
#[derive(Default)]
pub(super) struct Progress {
    pub(super) head: Option<Result<Answered, (StatusCode, String)>>,
    pub(super) chunks: Vec<Bytes>,
    /// `Some(false)` when the body did not arrive whole.
    pub(super) end: Option<bool>,
}

/// The downloads in progress, by the file they will become.
#[derive(Default)]
pub(crate) struct Flights(Mutex<HashMap<PathBuf, watch::Receiver<Progress>>>);

impl Flights {
    pub(super) fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, watch::Receiver<Progress>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Takes the download out of the list, however its task ends.
pub(super) struct Listed {
    pub(super) core: Arc<Core>,
    pub(super) file: PathBuf,
    pub(super) writing: Option<Writing>,
}

impl Drop for Listed {
    fn drop(&mut self) {
        self.core.flights.lock().remove(&self.file);
    }
}

pub(super) async fn fetch(
    listed: Listed,
    part: Option<Part>,
    address: String,
    headers: HeaderMap,
    progress: watch::Sender<Progress>,
    request: u64,
) {
    let answer = listed
        .core
        .origin
        .request(Method::GET, &address, headers)
        .await;
    let limit = listed.core.origin.file_limit();
    let failure = match &answer {
        Ok(answer) if answer.status().is_success() => {
            if too_large(answer, limit) {
                Some((StatusCode::BAD_GATEWAY, OriginError::TooLarge.to_string()))
            } else if is_mp4(&listed.core, &address) && is_page(answer) {
                Some((
                    StatusCode::BAD_GATEWAY,
                    "rncv-core: origin sent a page, not video".into(),
                ))
            } else {
                None
            }
        }
        Ok(answer) => Some((answer.status(), server::ORIGIN_ERROR.to_string())),
        Err(error) => Some((server::status_of(error), error.to_string())),
    };
    let mut answer = match (answer, failure) {
        (Ok(answer), None) => answer,
        (_, failure) => {
            // Unlisted first, so that a request after this one tries again.
            drop(listed);
            progress.send_modify(|p| p.head = failure.map(Err));
            return;
        }
    };
    let answered = Answered::of(&answer);
    progress.send_modify(|p| p.head = Some(Ok(answered.clone())));

    let temp = temp_path(&listed.file);
    // `None` once the disk fails: the players still get their bytes.
    let mut disk = File::create(&temp).ok();
    let mut received = 0u64;
    let ended = loop {
        match answer.chunk().await {
            Ok(Some(chunk)) => {
                received += chunk.len() as u64;
                if received > limit {
                    break false;
                }
                if disk.as_mut().is_some_and(|f| f.write_all(&chunk).is_err()) {
                    disk = None;
                }
                progress.send_modify(|p| p.chunks.push(chunk));
            }
            Ok(None) => break true,
            Err(_) => break false,
        }
    };
    let mut keep = ended && disk.is_some();
    // An empty MP4 is served and not kept.
    if received == 0 && is_mp4(&listed.core, &address) {
        keep = false;
    }
    let mut length_of_whole = None;
    match &part {
        None => keep = keep && answered.is_whole_file(received),
        Some(part) => match answered.is_part(part, received).filter(|_| keep) {
            Some(Some(total)) => {
                length_of_whole = Some(total);
                save_total(listed.file.clone(), total);
            }
            Some(None) => {
                totals().remove(&listed.file);
            }
            None => keep = false,
        },
    }
    drop(disk);
    let write = || fs::rename(&temp, &listed.file).is_ok();
    let kept = keep
        && match (&listed.writing, name_of(&listed.file)) {
            // Not written once the video was cancelled.
            (Some(writing), Some(name)) => writing.keep(name, received, length_of_whole, write),
            _ => write(),
        };
    if !kept {
        let _ = fs::remove_file(&temp);
    }
    log::write(
        if ended { "info" } else { "error" },
        "download",
        &format!(
            ",\"requestId\":{request},\"resource\":\"{}\",\"bytes\":{received},\"kept\":{kept}",
            log::resource(&address)
        ),
    );
    drop(listed);
    progress.send_modify(|p| p.end = Some(ended));
}

/// The answer of one reader of a download.
pub(super) async fn follow(
    mut progress: watch::Receiver<Progress>,
    kind: &'static str,
) -> Response<Body> {
    let head = match progress.wait_for(|p| p.head.is_some()).await {
        Ok(p) => p.head.clone(),
        Err(_) => None,
    };
    let answered = match head {
        Some(Ok(answered)) => answered,
        Some(Err((status, message))) => return server::text(status, &message),
        None => return server::text(StatusCode::BAD_GATEWAY, server::ORIGIN_ERROR),
    };

    let (sender, body) = server::channel_body();
    // The client drops the length of an answer that comes in chunks.
    let length = answered.announced;
    tokio::spawn(async move {
        let mut next = 0;
        loop {
            let (chunk, end) = {
                let p = progress.borrow_and_update();
                (p.chunks.get(next).cloned(), p.end)
            };
            if let Some(chunk) = chunk {
                if sender.send(Ok(chunk)).await.is_err() {
                    return;
                }
                next += 1;
                continue;
            }
            match end {
                Some(true) => return,
                None if progress.changed().await.is_ok() => continue,
                // An error body ends the connection: a short transfer.
                _ => break,
            }
        }
        let _ = sender.send(Err("rncv-core: origin cut off".into())).await;
    });

    let mut response = Response::new(body);
    *response.status_mut() = answered.status;
    server::set(&mut response, CONTENT_TYPE, kind);
    if let Some(length) = length {
        response
            .headers_mut()
            .insert(CONTENT_LENGTH, HeaderValue::from(length));
    }
    if let Some(encoding) = answered.encoding {
        response.headers_mut().insert(CONTENT_ENCODING, encoding);
    }
    if let Some(range) = answered.content_range {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}
