//! Prefetch, key rules and the log, for the app.

use super::indexing::error_json;
use super::serving::running;
use crate::{cache_name, index, keyrules, log, originheaders, prefetch, registry, server};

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

/// Puts the origin header rules (a JSON array) in force: `{"code":0,"rules":N}`,
/// or `{"code":-7,"error":"bad-config","field":…,"reason":…}` and the previous
/// rules stay.
pub(crate) fn origin_headers_set(rules: &str) -> String {
    std::panic::catch_unwind(|| match originheaders::set_json(rules) {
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
