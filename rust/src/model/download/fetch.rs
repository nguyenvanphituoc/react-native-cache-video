//! A download in progress, as its readers see it.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hyper::body::Bytes;
use hyper::{HeaderMap, Method, StatusCode};
use tokio::sync::watch;

use super::answered::{is_page, too_large, Answered};
use super::disk::{name_of, temp_path};
use super::range::is_mp4;
use super::totals::{save_total, totals};
use super::ORIGIN_ERROR;
use crate::model::log_ring as log;
use crate::model::origin::OriginError;
use crate::model::policy::cache_name::Part;
use crate::model::registry::Writing;
use crate::model::Core;

/// One download, as its readers see it.
#[derive(Default)]
pub(crate) struct Progress {
    pub head: Option<Result<Answered, (StatusCode, String)>>,
    pub chunks: Vec<Bytes>,
    /// `Some(false)` when the body did not arrive whole.
    pub end: Option<bool>,
}

/// The downloads in progress, by the file they will become.
#[derive(Default)]
pub(crate) struct Flights(Mutex<HashMap<PathBuf, watch::Receiver<Progress>>>);

impl Flights {
    pub fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, watch::Receiver<Progress>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Takes the download out of the list, however its task ends.
pub(crate) struct Listed {
    pub core: Arc<Core>,
    pub file: PathBuf,
    pub writing: Option<Writing>,
}

impl Drop for Listed {
    fn drop(&mut self) {
        self.core.flights.lock().remove(&self.file);
    }
}

pub(crate) async fn fetch(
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
        Ok(answer) => Some((answer.status(), ORIGIN_ERROR.to_string())),
        Err(error) => Some((error.status(), error.to_string())),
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
