//! The shared native core: a loopback server that caches HLS for the player,
//! whose origin requests are checked by the platform certificate verifier, and
//! the entry points the iOS and Android modules call. It carries no React
//! Native type.

pub mod cache_name;
mod download;
pub use download::save_total;
pub mod index;
pub mod keyrules;
pub mod log;
pub mod origin;
pub mod playlist;
pub mod prefetch;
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

/// The index of the cache folder, when the app asked for one.
static INDEX: Mutex<Option<Arc<index::Index>>> = Mutex::new(None);

fn the_index() -> Option<Arc<index::Index>> {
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
        if !owned {
            return Ok(Vec::new());
        }
        let folder = PathBuf::from(folder);
        let kind = index::PolicyKind::from_code(policy).ok_or(index::IndexError::BadArgument)?;
        if !folder.is_absolute() {
            return Err(index::IndexError::BadArgument);
        }
        let started = index::Index::start(&folder, kind, capacity)?;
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

fn error_json(error: index::IndexError) -> String {
    let field = error
        .field()
        .map_or_else(String::new, |field| format!(",\"field\":\"{field}\""));
    format!(
        "{{\"code\":{},\"error\":\"{}\"{field}}}",
        error.code(),
        error.name()
    )
}

/// Lets the developer's policy pick the victims, with `timeout_ms` to answer
/// (2000 is `index::DEFAULT_EVICTION_TIMEOUT_MS`). `{"code":0}`, or a refusal
/// that names the field. Lasts as long as the index that was started.
pub(crate) fn eviction_start(timeout_ms: f64) -> String {
    std::panic::catch_unwind(|| match the_index() {
        None => error_json(index::IndexError::NoIndex),
        Some(index) => index
            .set_eviction_timeout(timeout_ms)
            .map_or_else(error_json, |()| "{\"code\":0}".to_string()),
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

/// Puts the protect list (a JSON array of video keys) in force: `{"code":0,
/// "protected":N}`, or `{"code":-7,"error":"bad-config","field":"cache.protect"}`
/// and the previous list stays.
pub(crate) fn eviction_protect(keys: &str) -> String {
    std::panic::catch_unwind(|| match the_index() {
        None => error_json(index::IndexError::NoIndex),
        Some(index) => index.set_protected(keys).map_or_else(error_json, |count| {
            format!("{{\"code\":0,\"protected\":{count}}}")
        }),
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

/// Back to the built-in policy alone.
pub(crate) fn eviction_stop() {
    let _ = std::panic::catch_unwind(|| the_index().map(|index| index.clear_eviction()));
}

/// The developer's answer to request `id`, `victims` a JSON array of keys:
/// `{"code":0,"status":"applied","evicted":N,"skipped":N}`,
/// `{"code":-8,"status":"dropped","reason":…}` (late or unknown request) or
/// `{"code":-9,"status":"rejected","reason":…}` (the request still waits).
pub(crate) fn eviction_reply(id: f64, victims: &str) -> String {
    std::panic::catch_unwind(|| {
        let Some(index) = the_index() else {
            return error_json(index::IndexError::NoIndex);
        };
        let whole =
            id.is_finite() && id >= 0.0 && id.fract() == 0.0 && id <= 9_007_199_254_740_992.0;
        if !whole {
            return error_json(index::IndexError::BadArgument);
        }
        match index.reply_eviction(id as u64, victims) {
            index::Reply::Applied { evicted, skipped } => format!(
                "{{\"code\":0,\"status\":\"applied\",\"evicted\":{evicted},\"skipped\":{skipped}}}"
            ),
            index::Reply::Dropped(reason) => {
                format!("{{\"code\":-8,\"status\":\"dropped\",\"reason\":\"{reason}\"}}")
            }
            index::Reply::Rejected(reason) => {
                format!("{{\"code\":-9,\"status\":\"rejected\",\"reason\":\"{reason}\"}}")
            }
        }
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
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

/// Sets the level (`off`, `error`, `warn`, `info`, `debug`) and the size of the
/// event ring polled by the app. `{"code":0}` or a refusal naming the field.
pub(crate) fn log_configure(level: &str, ring_size: f64) -> String {
    std::panic::catch_unwind(|| match log::configure(level, ring_size) {
        Ok(()) => "{\"code\":0}".to_string(),
        Err(error) => format!(
            "{{\"code\":-7,\"error\":\"bad-config\",\"field\":\"{}\"}}",
            error.field
        ),
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

const NO_SERVER_JSON: &str = "{\"code\":-2,\"error\":\"no-server\"}";

/// The caching server's prefetch scheduler, run by `work`; `NO_SERVER_JSON`
/// when no caching server runs. Never unwinds into the caller.
fn with_prefetch(work: impl FnOnce(&prefetch::Prefetch, &server::Server) -> String) -> String {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let running = running();
        match running.as_ref().filter(|server| server.is_caching()) {
            Some(server) => work(server.prefetch(), server),
            None => NO_SERVER_JSON.to_string(),
        }
    }))
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

fn bad_config(field: &str) -> String {
    format!("{{\"code\":-7,\"error\":\"bad-config\",\"field\":\"{field}\"}}")
}

/// Sets the prefetch window, the videos downloading at once and whether the
/// downloads go on in the background. `{"code":0}` or a refusal naming the field.
pub(crate) fn prefetch_configure(window: f64, concurrency: f64, background: bool) -> String {
    with_prefetch(
        |prefetch, _| match prefetch.configure(window, concurrency, background) {
            Ok(()) => "{\"code\":0}".to_string(),
            Err(error) => bad_config(error.field),
        },
    )
}

/// Takes the first `window` of the addresses (a JSON array of strings) as the
/// videos to download. `{"code":0,"accepted":N}`.
pub(crate) fn prefetch_start(addresses: &str) -> String {
    let Some(addresses) = keyrules::string_list(addresses) else {
        return error_json(index::IndexError::BadArgument);
    };
    with_prefetch(|prefetch, _| match prefetch.start(&addresses) {
        Ok(accepted) => format!("{{\"code\":0,\"accepted\":{accepted}}}"),
        Err(prefetch::Refused::NoCache) => "{\"code\":-11,\"error\":\"no-cache\"}".to_string(),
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

/// Puts the key rules (a JSON array) in force: `{"code":0,"rules":N}`, or
/// `{"code":-7,"error":"bad-config","field":…,"rule":…,"reason":…}` and the
/// previous rules stay.
pub(crate) fn key_rules_set(rules: &str) -> String {
    std::panic::catch_unwind(|| match keyrules::set_json(rules) {
        Ok(count) => format!("{{\"code\":0,\"rules\":{count}}}"),
        Err(error) => error.json(),
    })
    .unwrap_or_else(|_| error_json(index::IndexError::BadArgument))
}

/// The cache key of `address` and the rules that shaped it:
/// `{"code":0,"key":…,"rule":<first rule applied or null>,"applied":[…]}`, or
/// `{"code":-10,"error":"no-key"}` for an address that has no key.
pub(crate) fn explain_key(address: &str) -> String {
    use registry::quoted;
    with_prefetch(|_, server| {
        let rules = keyrules::current();
        match cache_name::file_name_with(address, server.denylist(), rules.as_deref()) {
            None => "{\"code\":-10,\"error\":\"no-key\"}".to_string(),
            Some((key, applied)) => {
                let describe = |at: usize| {
                    let text = rules.as_ref().and_then(|rules| rules.describe(at));
                    format!(
                        "{{\"index\":{at},\"rule\":{}}}",
                        quoted(&text.unwrap_or_default())
                    )
                };
                let first = applied.first().map_or_else(
                    || "null".to_string(),
                    |&at| {
                        let text = rules.as_ref().and_then(|rules| rules.describe(at));
                        quoted(&text.unwrap_or_default())
                    },
                );
                format!(
                    "{{\"code\":0,\"key\":{},\"rule\":{first},\"applied\":{}}}",
                    quoted(&key),
                    registry::array(applied.iter().map(|&at| describe(at)))
                )
            }
        }
    })
}

/// Registers files of a video: one `<bytes>\t<total or nothing>\t<name>` per
/// line. The number of files indexed, or a negative code.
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

pub(crate) fn index_mark(owner: &str) {
    let _ = std::panic::catch_unwind(|| the_index().map(|index| index.mark(owner)));
}

pub(crate) fn index_release(owner: &str) {
    let _ = std::panic::catch_unwind(|| the_index().map(|index| index.release(owner)));
}

/// Stops the writes for the video, then takes it out of the index and deletes
/// its files. The names deleted, as a JSON array; `None` without an index.
pub(crate) fn index_remove(owner: &str) -> Option<String> {
    std::panic::catch_unwind(|| {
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

/// As `index_remove`, for every video.
pub(crate) fn index_clear() -> Option<String> {
    std::panic::catch_unwind(|| {
        let index = the_index()?;
        let named: Vec<String> = journal().cancel_names("", true).into_iter().collect();
        let removed = index.clear(&named);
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

/// Starts a guarded server that keeps nothing, replacing one of that kind. A
/// caching server stays, and its port is the answer. Returns the bound port, or
/// a negative code. Never unwinds into the caller.
pub(crate) fn start(port: i32) -> i32 {
    let Ok(port) = u16::try_from(port) else {
        return INVALID_ARGUMENT;
    };
    std::panic::catch_unwind(|| {
        let mut running = running();
        if let Some(server) = running.as_ref().filter(|server| server.is_caching()) {
            return i32::from(server.port());
        }
        replace(&mut running, |origin| {
            server::Server::start_guarded(port, origin)
        })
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
        let cache = server::Cache {
            folder,
            denylist: denylist.split_terminator('\n').map(String::from).collect(),
        };
        replace(&mut running(), |origin| {
            server::Server::journaled(port, origin, cache, Arc::clone(journal()), guarded)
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
