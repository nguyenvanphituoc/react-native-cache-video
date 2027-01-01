//! Headers the app asks the core to send to an origin, by host. Given as a JSON
//! array and applied in the order written; a later rule wins over an earlier
//! one for the same header name.
//!
//! ```json
//! [{"host":"cdn.example.com","headers":{"Authorization":"Bearer abc"}},
//!  {"host":"*.example.com","headers":{"X-Token":"t"}}]
//! ```
//!
//! A host is a name written in full, or `*.` and a name for every name under
//! it (not the name itself). Nothing is sent to a host no rule names. A header
//! that the core sets itself (the range, the length, the connection) is refused.
//! The rules are judged again for the host of each redirect, so a header a rule
//! gave is sent to a host only if a rule names that host.

use std::sync::{Arc, PoisonError, RwLock};

use hyper::header::{HeaderName, HeaderValue};
use hyper::HeaderMap;

use super::keyrules::Json;

/// The most rules, and the most headers in one rule.
pub const MAX_RULES: usize = 100;
pub const MAX_HEADERS: usize = 32;
/// The longest value of a header, in bytes.
pub const MAX_VALUE: usize = 8192;

/// Headers that the core decides, so an app cannot.
const OWN: [&str; 10] = [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "te",
    "trailer",
    "range",
    "if-range",
    "accept-encoding",
];

/// A set that was refused: the field the developer wrote and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeaderError {
    pub field: String,
    pub reason: &'static str,
}

impl HeaderError {
    pub fn json(&self) -> String {
        use crate::model::registry::quoted;
        format!(
            "{{\"code\":-7,\"error\":\"bad-config\",\"field\":{},\"reason\":{}}}",
            quoted(&self.field),
            quoted(self.reason)
        )
    }
}

#[derive(Debug)]
struct Rule {
    /// Lower case; with the leading `*.` removed when `under`.
    host: String,
    under: bool,
    headers: HeaderMap,
}

#[derive(Debug, Default)]
pub struct OriginHeaders(Vec<Rule>);

impl OriginHeaders {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Adds what the rules say for `host` to `headers`.
    pub fn apply(&self, host: &str, headers: &mut HeaderMap) {
        let host = host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        for rule in &self.0 {
            let hit = if rule.under {
                host.strip_suffix(&rule.host)
                    .is_some_and(|front| front.ends_with('.') && front.len() > 1)
            } else {
                host == rule.host
            };
            if hit {
                for (name, value) in &rule.headers {
                    headers.insert(name.clone(), value.clone());
                }
            }
        }
    }

    /// Checks `json` and makes the rules of it, or says which one is wrong.
    pub fn from_json(json: &str) -> Result<Self, HeaderError> {
        let fail = |index: Option<usize>, field: &str, reason: &'static str| HeaderError {
            field: match index {
                Some(index) if field.is_empty() => format!("origin.headers[{index}]"),
                Some(index) => format!("origin.headers[{index}].{field}"),
                None => "origin.headers".to_string(),
            },
            reason,
        };
        let items = match Json::parse(json) {
            None => return Err(fail(None, "", "not JSON")),
            Some(Json::Arr(items)) => items,
            Some(_) => return Err(fail(None, "", "not an array of rules")),
        };
        if items.len() > MAX_RULES {
            return Err(fail(None, "", "too many rules"));
        }
        let mut rules = Vec::new();
        for (at, item) in items.iter().enumerate() {
            let Json::Obj(members) = item else {
                return Err(fail(Some(at), "", "not an object"));
            };
            let member = |name: &str| members.iter().find(|(n, _)| n == name).map(|(_, v)| v);
            let Some(Json::Str(host)) = member("host") else {
                return Err(fail(Some(at), "host", "not a string"));
            };
            let (under, name) = match host.strip_prefix("*.") {
                Some(rest) => (true, rest),
                None => (false, host.as_str()),
            };
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            let plain = |c: char| c.is_ascii_alphanumeric() || "-.:".contains(c);
            // A colon is for an IPv6 address; one colon is a port, which a host
            // never carries here, so such a rule would never match.
            let port = name.matches(':').count() == 1;
            if name.is_empty() || !name.chars().all(plain) || name.contains("..") || port {
                return Err(fail(Some(at), "host", "not a host name"));
            }
            let Some(Json::Obj(pairs)) = member("headers") else {
                return Err(fail(Some(at), "headers", "not an object"));
            };
            if pairs.is_empty() || pairs.len() > MAX_HEADERS {
                return Err(fail(Some(at), "headers", "not 1 to 32 headers"));
            }
            let mut headers = HeaderMap::new();
            for (key, value) in pairs {
                let Json::Str(value) = value else {
                    return Err(fail(Some(at), "headers", "a value is not a string"));
                };
                let Ok(header) = HeaderName::from_bytes(key.as_bytes()) else {
                    return Err(fail(Some(at), "headers", "not a header name"));
                };
                if OWN.contains(&header.as_str()) {
                    return Err(fail(Some(at), "headers", "a header the core sets itself"));
                }
                if value.len() > MAX_VALUE {
                    return Err(fail(Some(at), "headers", "a value is too long"));
                }
                let Ok(value) = HeaderValue::from_str(value) else {
                    return Err(fail(Some(at), "headers", "not a header value"));
                };
                headers.insert(header, value);
            }
            rules.push(Rule {
                host: name,
                under,
                headers,
            });
        }
        Ok(Self(rules))
    }
}

static ACTIVE: RwLock<Option<Arc<OriginHeaders>>> = RwLock::new(None);

/// The rules in force, or none.
pub fn current() -> Option<Arc<OriginHeaders>> {
    ACTIVE
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Puts `json` in force. A refused set changes nothing: the previous rules
/// stay. Returns how many rules are in force.
pub fn set_json(json: &str) -> Result<usize, HeaderError> {
    let rules = OriginHeaders::from_json(json)?;
    let count = rules.len();
    *ACTIVE.write().unwrap_or_else(PoisonError::into_inner) = (count > 0).then(|| Arc::new(rules));
    Ok(count)
}
