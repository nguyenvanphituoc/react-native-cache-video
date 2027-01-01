//! The index of the cache folder, for the app.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use super::cache::drop_prefetch;
use super::server::journal;
use crate::model::{index, registry};
use crate::INVALID_ARGUMENT;

/// The index of the cache folder, when the app asked for one.
static INDEX: Mutex<Option<Arc<index::Index>>> = Mutex::new(None);

/// The folder of an index that could not be started: `clear` still empties it.
static REFUSED: Mutex<Option<PathBuf>> = Mutex::new(None);

fn refused() -> std::sync::MutexGuard<'static, Option<PathBuf>> {
    REFUSED.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(super) fn the_index() -> Option<Arc<index::Index>> {
    INDEX.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

/// Opens the index of `folder` for the app, or, with `owned` false, closes any
/// and makes none: the JavaScript registry decides. Returns
/// `{"code":0,"notices":[…]}`, or `{"code":<negative>,"error":"<name>"}` when
/// the index was refused (the cache folder cannot be written, a bad limit): no
/// index then runs and nothing is evicted.
pub(crate) fn index_start(folder: &str, policy: i32, capacity: f64, owned: bool) -> String {
    let outcome = std::panic::catch_unwind(|| {
        let mut slot = INDEX.lock().unwrap_or_else(PoisonError::into_inner);
        // The old one first: it writes its index once more, and a new one for
        // the same folder reads that.
        if let Some(old) = slot.take() {
            journal().attach(None);
            drop(old);
        }
        *refused() = None;
        if !owned {
            return Ok(Vec::new());
        }
        let folder = PathBuf::from(folder);
        let kind = index::PolicyKind::from_code(policy).ok_or(index::IndexError::BadArgument)?;
        if !folder.is_absolute() {
            return Err(index::IndexError::BadArgument);
        }
        let started = index::Index::start(&folder, kind, capacity).inspect_err(|error| {
            if matches!(error, index::IndexError::Unwritable) {
                *refused() = Some(folder.clone());
            }
        })?;
        journal().attach(Some(Arc::clone(&started.index)));
        *slot = Some(started.index);
        Ok(started.notices)
    })
    .unwrap_or(Err(index::IndexError::BadArgument));
    match outcome {
        Ok(notices) => format!(
            "{{\"code\":0,\"notices\":[{}]}}",
            notices
                .iter()
                .map(index::Notice::json)
                .collect::<Vec<_>>()
                .join(",")
        ),
        Err(error) => error_json(error),
    }
}

pub(super) fn error_json(error: index::IndexError) -> String {
    let field = error
        .field()
        .map_or_else(String::new, |field| format!(",\"field\":\"{field}\""));
    format!(
        "{{\"code\":{},\"error\":\"{}\"{field}}}",
        error.code(),
        error.name()
    )
}

/// `{"code":0,"entries":[{"key","size","files","count","lastAccess","loose"}]}`,
/// or `{"code":-3,"error":"no-index"}`.
pub(crate) fn index_dump() -> String {
    std::panic::catch_unwind(|| {
        the_index().map_or_else(
            || error_json(index::IndexError::NoIndex),
            |index| format!("{{\"code\":0,\"entries\":{}}}", index.dump()),
        )
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

/// Registers files of a video: one `<bytes>\t<total or nothing>\t<name>` per
/// line. The number of files indexed, or a negative code.
#[cfg(not(target_os = "android"))]
pub(crate) fn index_register(owner: &str, files: &str) -> i32 {
    std::panic::catch_unwind(|| {
        let Some(index) = the_index() else {
            return index::IndexError::NoIndex.code();
        };
        let lines: Vec<(u64, Option<u64>, &str)> = files
            .lines()
            .filter_map(|line| {
                let mut parts = line.splitn(3, '\t');
                let bytes = parts.next()?.parse().ok()?;
                let total = parts.next()?;
                let total = if total.is_empty() {
                    None
                } else {
                    Some(total.parse().ok()?)
                };
                Some((bytes, total, parts.next()?))
            })
            .collect();
        let files: Vec<index::NewFile> = lines
            .iter()
            .map(|&(bytes, total, name)| index::NewFile { name, bytes, total })
            .collect();
        i32::try_from(index.register(owner, &files)).unwrap_or(i32::MAX)
    })
    .unwrap_or(INVALID_ARGUMENT)
}

#[cfg(not(target_os = "android"))]
pub(crate) fn index_mark(owner: &str) {
    let _ = std::panic::catch_unwind(|| the_index().map(|index| index.mark(owner)));
}

#[cfg(not(target_os = "android"))]
pub(crate) fn index_release(owner: &str) {
    let _ = std::panic::catch_unwind(|| the_index().map(|index| index.release(owner)));
}

/// Stops the writes for the video, then takes it out of the index and deletes
/// its files. The names deleted, as a JSON array; `None` without an index.
pub(crate) fn index_remove(owner: &str) -> Option<String> {
    std::panic::catch_unwind(|| {
        // Prefetch first, so that it brings nothing back.
        drop_prefetch(Some(owner));
        let index = the_index()?;
        let named = journal().cancel_names(owner, false);
        let named: Vec<String> = named.into_iter().collect();
        let removed = index.remove(owner, &named);
        Some(registry::array(
            removed.iter().map(|name| registry::quoted(name)),
        ))
    })
    .ok()
    .flatten()
}

/// As `index_remove`, for every video. Also without an index, when it could not
/// be written at start: a full disk must be able to be emptied.
pub(crate) fn index_clear() -> Option<String> {
    std::panic::catch_unwind(|| {
        drop_prefetch(None);
        let removed = match the_index() {
            Some(index) => {
                let named: Vec<String> = journal().cancel_names("", true).into_iter().collect();
                index.clear(&named)
            }
            None => {
                let folder = refused().clone()?;
                journal().cancel_names("", true);
                index::empty(&folder)
            }
        };
        Some(registry::array(
            removed.iter().map(|name| registry::quoted(name)),
        ))
    })
    .ok()
    .flatten()
}

/// 0, or a negative code: no index, or a limit that is not a whole number
/// above zero (the old limit stays).
pub(crate) fn index_set_limit(capacity: f64) -> i32 {
    std::panic::catch_unwind(|| match the_index() {
        None => index::IndexError::NoIndex.code(),
        Some(index) => index
            .set_limit(capacity)
            .map_or_else(index::IndexError::code, |()| 0),
    })
    .unwrap_or(INVALID_ARGUMENT)
}

pub(crate) fn index_status() -> Option<String> {
    std::panic::catch_unwind(|| the_index().map(|index| index.status()))
        .ok()
        .flatten()
}

/// Writes the index once more and closes it.
pub(crate) fn index_stop() {
    let _ = std::panic::catch_unwind(|| {
        let old = INDEX.lock().unwrap_or_else(PoisonError::into_inner).take();
        journal().attach(None);
        drop(old);
    });
}
