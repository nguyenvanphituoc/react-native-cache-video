//! The shared native core: a loopback server that caches HLS for the player,
//! whose origin requests are checked by the platform certificate verifier, and
//! the entry points the iOS and Android modules call. It carries no React
//! Native type.

pub mod cache_name;
mod download;
pub use download::save_total;
pub mod log;
pub mod origin;
pub mod playlist;
mod registry;
pub use registry::Journal;
mod revocation;
pub mod server;

#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
pub mod ios;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

/// What the C and JNI bridges return instead of a port.
pub const INVALID_ARGUMENT: i32 = -1;
pub const NO_SERVER: i32 = -2;

/// One server for the app.
static RUNNING: Mutex<Option<server::Server>> = Mutex::new(None);

fn running() -> MutexGuard<'static, Option<server::Server>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// One journal for the app: reports not yet taken outlive a stopped server.
fn journal() -> &'static Arc<Journal> {
    static JOURNAL: OnceLock<Arc<Journal>> = OnceLock::new();
    JOURNAL.get_or_init(Arc::default)
}

/// Starts a server that keeps nothing, replacing one of that kind. A caching
/// server stays, and its port is the answer. Returns the bound port, or a
/// negative code. Never unwinds into the caller.
pub(crate) fn start(port: i32) -> i32 {
    let Ok(port) = u16::try_from(port) else {
        return INVALID_ARGUMENT;
    };
    std::panic::catch_unwind(|| {
        let mut running = running();
        if let Some(server) = running.as_ref().filter(|server| server.is_caching()) {
            return i32::from(server.port());
        }
        replace(&mut running, |origin| server::Server::start(port, origin))
    })
    .unwrap_or(NO_SERVER)
}

/// Starts the caching server on `port`, replacing a running one. `denylist`
/// holds one parameter name per line, each line ended. Returns as `start` does.
pub(crate) fn serve(port: i32, cache_folder: &str, denylist: &str) -> i32 {
    let folder = PathBuf::from(cache_folder);
    let (Ok(port), true) = (u16::try_from(port), folder.is_absolute()) else {
        return INVALID_ARGUMENT;
    };
    std::panic::catch_unwind(|| {
        let cache = server::Cache {
            folder,
            denylist: denylist.split_terminator('\n').map(String::from).collect(),
        };
        replace(&mut running(), |origin| {
            server::Server::journaled(port, origin, cache, Arc::clone(journal()))
        })
    })
    .unwrap_or(NO_SERVER)
}

/// The reports of the caching server, as `Journal::take` gives them; the port
/// is 0 when it no longer serves.
pub(crate) fn poll() -> Option<String> {
    std::panic::catch_unwind(|| {
        let port = running()
            .as_ref()
            .filter(|server| server.is_caching() && server.is_alive())
            .map_or(0, server::Server::port);
        journal().take(port)
    })
    .ok()
}

/// As `Journal::cancel`.
pub(crate) fn cancel(playlist: &str, listed: bool) -> Option<String> {
    std::panic::catch_unwind(|| journal().cancel(playlist, listed)).ok()
}

/// The totals the app knows from before: `<total>\t<file name>` per line, for
/// parts kept in `cache_folder`.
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
    running: &mut Option<server::Server>,
    start: impl FnOnce(origin::Origin) -> std::io::Result<server::Server>,
) -> i32 {
    // In an app only: elsewhere the panic messages are wanted.
    if cfg!(any(target_os = "android", target_os = "ios")) {
        log::quiet_panics();
    }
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
