//! Key rules: what the developer says about which parts of an address make a
//! cache key, given as a JSON array and applied in the order written.
//!
//! ```json
//! [{"rule":"dropParams","params":["token","sig"]},
//!  {"rule":"keepParams","params":["id"]},
//!  {"rule":"dropHost","hosts":["cdn1.example.com"]},
//!  {"rule":"keepHost","hosts":["cdn.example.com"]},
//!  {"rule":"replacePathPart","pattern":"seg-*","with":"seg"}]
//! ```
//!
//! The rule set is a fixed list, so a key never needs outside data. A path
//! pattern holds letters, digits, `- _ . ~ % , = : @`, `?` for one character and
//! `*` for any run of them, and has at most `MAX_PATTERN` characters; it is
//! matched against one path segment at a time by a loop that does at most

use std::sync::{Arc, RwLock};

mod json;
mod parse;
mod rules;

pub(crate) use json::{string_list, Json};
pub use rules::{KeyRules, Parts};

/// The longest path pattern, in characters.
pub const MAX_PATTERN: usize = 64;
/// The longest replacement of a path part, in characters.
pub const MAX_REPLACEMENT: usize = 256;
/// The most rules, and the most names in one rule.
pub const MAX_RULES: usize = 100;
pub const MAX_NAMES: usize = 100;

/// A rule set that was refused: the field the developer wrote (`keyRules` or
/// `keyRules[2].pattern`), the rule's name when it has one, and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RuleError {
    pub field: String,
    pub rule: String,
    pub reason: &'static str,
}

impl RuleError {
    pub fn json(&self) -> String {
        use crate::model::registry::quoted;
        format!(
            "{{\"code\":-7,\"error\":\"bad-config\",\"field\":{},\"rule\":{},\"reason\":{}}}",
            quoted(&self.field),
            quoted(&self.rule),
            quoted(self.reason)
        )
    }
}

static ACTIVE: RwLock<Option<Arc<KeyRules>>> = RwLock::new(None);

/// The rules in force, or none. A request takes them once, so a download that
/// started under the old rules ends under them.
pub fn current() -> Option<Arc<KeyRules>> {
    ACTIVE
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Puts `json` in force. A refused set changes nothing: the previous rules
/// stay. Returns how many rules are in force.
pub fn set_json(json: &str) -> Result<usize, RuleError> {
    let rules = KeyRules::from_json(json)?;
    let count = rules.len();
    *ACTIVE
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = (count > 0).then(|| Arc::new(rules));
    Ok(count)
}
