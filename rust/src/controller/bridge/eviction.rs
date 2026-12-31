//! The developer's eviction policy, for the app.

use super::indexing::{error_json, the_index};
use crate::model::index;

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
