//! What the app decides about an address: whether it is cached, its cache key,
//! the key rules and the headers its origin is sent.

use std::sync::{Arc, PoisonError, RwLock};

pub mod cache_name;
pub mod keyrules;
pub mod originheaders;

/// The videos of one file that are cached, by the extension of their address.
/// HLS, whose extension is `m3u8`, is cached too.
pub(crate) const FILES: [&str; 6] = ["mp4", "m4v", "mov", "webm", "avi", "wmv"];
/// The extensions of the files a playlist is made of.
const PARTS: [&str; 13] = [
    "ts", "m4s", "m4a", "aac", "ac3", "ec3", "mp3", "vtt", "webvtt", "key", "cmfv", "cmfa", "cmft",
];
/// Why any other address is refused.
pub(crate) const UNSUPPORTED: &str = "rncv-core: unsupported format";

/// The extension of the address's path, in lower case; empty without one.
fn extension_of(address: &str) -> String {
    let path = cache_name::parse(address).map(|url| url.path);
    cache_name::extension(path.as_deref().unwrap_or("")).to_ascii_lowercase()
}

/// Whether the app may ask for `address` to be cached.
pub(crate) fn is_video(address: &str) -> bool {
    let extension = extension_of(address);
    extension == "m3u8" || FILES.contains(&extension.as_str())
}

/// Whether a player may ask for `address` with no playlist served that lists it.
pub(crate) fn is_video_or_part(address: &str) -> bool {
    is_video(address) || PARTS.contains(&extension_of(address).as_str())
}

/// The signing parameters when the app's list is empty.
const DEFAULT_SIGNING: [&str; 5] = ["Expires", "Signature", "Key-Pair-Id", "Policy", "token"];

static SIGNING: RwLock<Option<Arc<[String]>>> = RwLock::new(None);

/// The app's list of signing parameters, when it set one.
pub(crate) fn signing_params() -> Option<Arc<[String]>> {
    SIGNING
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Puts `params` in force, in place of the list a server was started with; an
/// empty list gives the default one. Returns how many are in force, or `None`
/// for a name that is empty or has a line break: the old list stays.
pub(crate) fn set_signing_params(mut params: Vec<String>) -> Option<usize> {
    if params
        .iter()
        .any(|name| name.is_empty() || name.contains(['\n', '\r']))
    {
        return None;
    }
    if params.is_empty() {
        params = DEFAULT_SIGNING.map(String::from).to_vec();
    }
    let count = params.len();
    *SIGNING.write().unwrap_or_else(PoisonError::into_inner) = Some(params.into());
    Some(count)
}
