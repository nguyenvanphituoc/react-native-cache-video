//! Why a call of the app did nothing, each with its code.

use crate::model::policy::UNSUPPORTED;
use crate::model::registry::quoted;

/// A value that is not what the call takes.
pub(crate) fn bad_argument() -> String {
    "{\"code\":-1,\"error\":\"bad-argument\"}".to_string()
}

/// The same for a setting, by the name the developer wrote.
pub(crate) fn bad_value(field: &str) -> String {
    format!(
        "{{\"code\":-1,\"error\":\"bad-argument\",\"field\":{}}}",
        quoted(field)
    )
}

pub(crate) fn no_server() -> String {
    "{\"code\":-2,\"error\":\"no-server\"}".to_string()
}

/// A setting that was refused.
pub(crate) fn bad_config(field: &str) -> String {
    format!(
        "{{\"code\":-7,\"error\":\"bad-config\",\"field\":{}}}",
        quoted(field)
    )
}

/// An address that has no cache key.
pub(crate) fn no_key() -> String {
    "{\"code\":-10,\"error\":\"no-key\"}".to_string()
}

/// An address of a kind that is not cached.
pub(crate) fn unsupported() -> String {
    format!(
        "{{\"code\":-12,\"error\":\"unsupported\",\"reason\":{}}}",
        quoted(UNSUPPORTED)
    )
}
