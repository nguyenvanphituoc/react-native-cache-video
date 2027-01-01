//! The one task of a download: it asks the origin, passes the body on and
//! keeps the file when it arrived whole.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use hyper::{HeaderMap, Method, StatusCode};
use tokio::task::AbortHandle;

use super::answered::{is_page, too_large, Answered};
use super::disk::{name_of, temp_path};
use super::range::is_mp4;
use super::serve::{Download, Feed};
use super::totals::{save_total, totals};
use super::ORIGIN_ERROR;
use crate::model::log_ring as log;
use crate::model::origin::OriginError;
use crate::model::policy::cache_name::Part;
use crate::model::prefetch::Live;
use crate::model::registry::Writing;
use crate::model::Core;

/// The downloads in progress, by the file they will become.
#[derive(Default)]
pub(crate) struct Flights(Mutex<HashMap<PathBuf, Download>>);

impl Flights {
    pub fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, Download>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stops the downloads of the files `wanted` names, whoever reads them.
    pub fn stop(&self, wanted: impl Fn(&str) -> bool) {
        self.lock().retain(|file, download| {
            let stopped = name_of(file).is_some_and(&wanted);
            if stopped {
                download.stop();
            }
            !stopped
        });
    }
}

/// Who a download is for, and what stops it.
#[derive(Default)]
pub(super) struct Audience {
    /// A player asked for it: it goes on when every reader is gone.
    player: bool,
    /// Held while a player waits: prefetch starts no file meanwhile.
    live: Option<Live>,
    /// It is not to be written any more.
    pub(super) stopped: bool,
    task: Option<AbortHandle>,
}

impl Audience {
    /// Takes in one more who asks, a player when `live` is given; `false` when
    /// the download was stopped.
    pub(super) fn join(&mut self, live: Option<Live>) -> bool {
        if let (false, Some(live)) = (self.stopped, live) {
            self.player = true;
            self.live.get_or_insert(live);
        }
        !self.stopped
    }

    pub(super) fn run_by(&mut self, task: AbortHandle) {
        self.task = Some(task);
    }

    pub(super) fn stop(&mut self) {
        self.stopped = true;
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }

    /// The last reader left: what only prefetch asked for is stopped.
    pub(super) fn unread(&mut self) {
        if !self.player {
            self.stop();
        }
    }

    /// The download ended: no player waits for it.
    pub(super) fn over(&mut self) {
        self.live = None;
    }
}

/// Takes the download out of the list, however its task ends.
pub(crate) struct Listed {
    pub core: Arc<Core>,
    pub file: PathBuf,
    pub writing: Option<Writing>,
    pub download: Download,
}

impl Drop for Listed {
    fn drop(&mut self) {
        let mut flights = self.core.flights.lock();
        // A stopped download may have another one in its place by now.
        let listed = flights.get(&self.file);
        if listed.is_some_and(|listed| listed.same(&self.download)) {
            flights.remove(&self.file);
        }
        self.download.over();
    }
}

/// The temporary file of a download, removed also when its task is stopped.
struct Temp(PathBuf);

impl Drop for Temp {
    fn drop(&mut self) {
        // Nothing is there once the file was renamed.
        let _ = fs::remove_file(&self.0);
    }
}

pub(crate) async fn fetch(
    listed: Listed,
    part: Option<Part>,
    address: String,
    headers: HeaderMap,
    feed: Feed,
    request: u64,
) {
    let answer = listed
        .core
        .origin
        .request(Method::GET, &address, headers)
        .await;
    let limit = listed.core.origin.file_limit();
    let failure = match &answer {
        Ok(answer) if answer.status.is_success() => {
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
        Ok(answer) => Some((answer.status, ORIGIN_ERROR.to_string())),
        Err(error) => Some((error.status(), error.to_string())),
    };
    let mut answer = match (answer, failure) {
        (Ok(answer), None) => answer,
        (_, failure) => {
            // Unlisted first, so that a request after this one tries again.
            drop(listed);
            if let Some(failure) = failure {
                feed.head(Err(failure));
            }
            return;
        }
    };
    let mut answered = Answered::of(&answer);
    let temp = Temp(temp_path(&listed.file));
    // A disk that takes nothing only means nothing is kept: the players still
    // get their bytes.
    feed.open(&temp.0);
    feed.head(Ok(answered.clone()));
    let mut received = 0u64;
    let ended = loop {
        match answer.chunk().await {
            Ok(Some(chunk)) => {
                received += chunk.len() as u64;
                if received > limit {
                    break false;
                }
                feed.push(chunk).await;
            }
            Ok(None) => break true,
            Err(_) => break false,
        }
    };
    // Some transports say only at the end how the body was framed.
    answered.delimited = answer.delimited.get();
    let mut keep = ended && feed.on_disk();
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
    let write = || feed.unless_stopped(|| fs::rename(&temp.0, &listed.file).is_ok());
    let kept = keep
        && match (&listed.writing, name_of(&listed.file)) {
            // Not written once the video was cancelled.
            (Some(writing), Some(name)) => writing.keep(name, received, length_of_whole, write),
            _ => write(),
        };
    drop(temp);
    log::write(
        if ended { "info" } else { "error" },
        "download",
        &format!(
            ",\"requestId\":{request},\"resource\":\"{}\",\"bytes\":{received},\"kept\":{kept}",
            log::resource(&address)
        ),
    );
    drop(listed);
    feed.end(ended, answered.ends_when_closed());
}
