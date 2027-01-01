//! The server of the app: one at a time, and the journal that outlives it.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use crate::controller::http::Server;
#[cfg(not(target_os = "android"))]
use crate::model::download::save_total;
use crate::model::log_ring as log;
use crate::model::origin;
use crate::model::registry::Journal;
use crate::model::Cache;
use crate::{INVALID_ARGUMENT, NO_SERVER};

/// One server for the app.
static RUNNING: Mutex<Option<Server>> = Mutex::new(None);

pub(super) fn running() -> MutexGuard<'static, Option<Server>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What the last caching server kept, for a lookup while none runs: the app
/// in the background still plays its files.
static KEPT: Mutex<Option<Cache>> = Mutex::new(None);

pub(super) fn kept() -> Option<Cache> {
    KEPT.lock().unwrap_or_else(PoisonError::into_inner).clone()
}

/// One journal for the app: reports not yet taken outlive a stopped server.
pub(super) fn journal() -> &'static Arc<Journal> {
    static JOURNAL: OnceLock<Arc<Journal>> = OnceLock::new();
    JOURNAL.get_or_init(Arc::default)
}

/// Starts a guarded server that keeps nothing, replacing one of that kind. A
/// caching server stays, and its port is the answer. Returns the bound port, or
/// a negative code. Never unwinds into the caller.
#[cfg(not(target_os = "android"))]
pub(crate) fn start(port: i32) -> i32 {
    let Ok(port) = u16::try_from(port) else {
        return INVALID_ARGUMENT;
    };
    std::panic::catch_unwind(|| {
        let mut running = running();
        if let Some(server) = running.as_ref().filter(|server| server.is_caching()) {
            return i32::from(server.port());
        }
        replace(&mut running, |origin| Server::start_guarded(port, origin))
    })
    .unwrap_or(NO_SERVER)
}

/// Starts the caching server on `port`, replacing a running one. `denylist`
/// holds one parameter name per line, each line ended. The apps ask for a
/// `guarded` one, see `secret`. Returns as `start` does.
pub(crate) fn serve(port: i32, cache_folder: &str, denylist: &str, guarded: bool) -> i32 {
    let folder = PathBuf::from(cache_folder);
    let (Ok(port), true) = (u16::try_from(port), folder.is_absolute()) else {
        return INVALID_ARGUMENT;
    };
    std::panic::catch_unwind(|| {
        let cache = Cache {
            folder,
            denylist: denylist.split_terminator('\n').map(String::from).collect(),
        };
        *KEPT.lock().unwrap_or_else(PoisonError::into_inner) = Some(cache.clone());
        replace(&mut running(), |origin| {
            Server::journaled(port, origin, cache, Arc::clone(journal()), guarded)
        })
    })
    .unwrap_or(NO_SERVER)
}

/// What the proxy address of the running guarded server must carry; `None`
/// when none runs.
pub(crate) fn secret() -> Option<String> {
    std::panic::catch_unwind(|| {
        running()
            .as_ref()
            .filter(|server| server.is_alive())
            .and_then(|server| server.secret().map(String::from))
    })
    .ok()
    .flatten()
}

/// The reports of the caching server, as `Journal::take` gives them; the port
/// is 0 when it no longer serves.
pub(crate) fn poll() -> Option<String> {
    std::panic::catch_unwind(|| {
        let port = running()
            .as_ref()
            .filter(|server| server.is_caching() && server.is_alive())
            .map_or(0, Server::port);
        journal().take(port)
    })
    .ok()
}

/// As `Journal::cancel`.
#[cfg(not(target_os = "android"))]
pub(crate) fn cancel(playlist: &str, listed: bool) -> Option<String> {
    std::panic::catch_unwind(|| journal().cancel(playlist, listed)).ok()
}

/// The totals the app knows from before: `<total>\t<file name>` per line, for
/// parts kept in `cache_folder`.
#[cfg(not(target_os = "android"))]
pub(crate) fn save_totals(cache_folder: &str, totals: &str) {
    let _ = std::panic::catch_unwind(|| {
        let folder = PathBuf::from(cache_folder);
        for line in totals.lines() {
            if let Some((total, name)) = line.split_once('\t') {
                if let (Ok(total), false) = (total.parse(), name.contains('/')) {
                    save_total(folder.join(name), total);
                }
            }
        }
    });
}

fn replace(
    running: &mut Option<Server>,
    start: impl FnOnce(origin::Origin) -> std::io::Result<Server>,
) -> i32 {
    // In an app only: elsewhere the panic messages are wanted.
    if cfg!(any(target_os = "android", target_os = "ios")) {
        log::quiet_panics();
    }
    // A check build says so, and the pack check looks for these words.
    #[cfg(feature = "local-origins")]
    log::write("warn", "rncv-local-origins-allowed", "");
    // Drop the old server first, so the same port can be taken again.
    running.take();
    let Ok(server) = origin::Origin::platform().and_then(start) else {
        return NO_SERVER;
    };
    let bound = i32::from(server.port());
    *running = Some(server);
    bound
}

/// Stops whatever server is running.
pub(crate) fn stop() {
    // A fault while stopping must not reach the caller either.
    let _ = std::panic::catch_unwind(|| {
        // Stopped outside the lock: it waits for the answers being written.
        let server = running().take();
        drop(server);
    });
}
