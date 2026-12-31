//! What the app decides: the log, the cache keys and the origins.

use std::panic::catch_unwind;

use super::prefetch::{forget_prefetched, with_prefetch};
use crate::model::log_ring as log;
use crate::model::origin;
use crate::model::policy::{self, cache_name, keyrules, originheaders};
use crate::model::registry::{self, quoted};
use crate::view::dto::error;

/// Sets the level (`off`, `error`, `warn`, `info`, `debug`) and the size of the
/// event ring polled by the app. `{"code":0}` or a refusal naming the field.
pub(crate) fn log_configure(level: &str, ring_size: f64) -> String {
    catch_unwind(|| match log::configure(level, ring_size) {
        Ok(()) => "{\"code\":0}".to_string(),
        Err(refused) => error::bad_config(refused.field),
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// Puts the key rules (a JSON array) in force: `{"code":0,"rules":N}`, or
/// `{"code":-7,"error":"bad-config","field":…,"rule":…,"reason":…}` and the
/// previous rules stay.
pub(crate) fn key_rules_set(rules: &str) -> String {
    catch_unwind(|| match keyrules::set_json(rules) {
        Ok(count) => {
            forget_prefetched();
            format!("{{\"code\":0,\"rules\":{count}}}")
        }
        Err(refused) => refused.json(),
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// Puts the signing parameters (a JSON array of names) in force, those left out
/// of every cache key; an empty array gives the default ones.
/// `{"code":0,"params":N}`, or a refusal and the previous list stays.
pub(crate) fn signing_params_set(params: &str) -> String {
    catch_unwind(|| {
        let set = keyrules::string_list(params).and_then(policy::set_signing_params);
        match set {
            Some(count) => {
                forget_prefetched();
                format!("{{\"code\":0,\"params\":{count}}}")
            }
            None => error::bad_config("signingParams"),
        }
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// Puts the hosts (a JSON array) that may be private in force, each one exact
/// host: `{"code":0,"hosts":N}`, or a refusal naming the entry and the previous
/// list stays.
pub(crate) fn private_hosts_set(hosts: &str) -> String {
    const FIELD: &str = "origin.allowPrivateHosts";
    catch_unwind(|| {
        let Some(hosts) = keyrules::string_list(hosts) else {
            return error::bad_config(FIELD);
        };
        match origin::allow_private_hosts(&hosts) {
            Ok(count) => format!("{{\"code\":0,\"hosts\":{count}}}"),
            Err(at) => error::bad_config(&format!("{FIELD}[{at}]")),
        }
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// Puts the origin header rules (a JSON array) in force: `{"code":0,"rules":N}`,
/// or `{"code":-7,"error":"bad-config","field":…,"reason":…}` and the previous
/// rules stay.
pub(crate) fn origin_headers_set(rules: &str) -> String {
    catch_unwind(|| match originheaders::set_json(rules) {
        Ok(count) => format!("{{\"code\":0,\"rules\":{count}}}"),
        Err(refused) => refused.json(),
    })
    .unwrap_or_else(|_| error::bad_argument())
}

/// The cache key of `address` and the rules that shaped it:
/// `{"code":0,"key":…,"rule":<first rule applied or null>,"applied":[…]}`, or
/// `{"code":-10,"error":"no-key"}` for an address that has no key.
pub(crate) fn explain_key(address: &str) -> String {
    with_prefetch(|_, server| {
        let rules = keyrules::current();
        match cache_name::file_name_with(address, &server.denylist(), rules.as_deref()) {
            None => error::no_key(),
            Some((key, applied)) => {
                let text = |at: usize| {
                    let text = rules.as_ref().and_then(|rules| rules.describe(at));
                    quoted(&text.unwrap_or_default())
                };
                let first = applied
                    .first()
                    .map_or_else(|| "null".to_string(), |&at| text(at));
                format!(
                    "{{\"code\":0,\"key\":{},\"rule\":{first},\"applied\":{}}}",
                    quoted(&key),
                    registry::array(
                        applied
                            .iter()
                            .map(|&at| format!("{{\"index\":{at},\"rule\":{}}}", text(at)))
                    )
                )
            }
        }
    })
}
