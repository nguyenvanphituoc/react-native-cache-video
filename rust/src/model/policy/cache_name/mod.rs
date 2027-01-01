//! Cache file names, the same as the JavaScript library derives them
//! (`src/Utils/cacheKeyPolicy.ts`), so that both proxies share one cache folder.
//!
//! JavaScript parses addresses with `whatwg-url-without-unicode`, which keeps
//! the host as written (no lower-casing, no punycode). That is why this module
//! has its own parser for `http` and `https` addresses instead of using the one
//! the download client uses.

use std::borrow::Cow;
use std::path::{Path, PathBuf};

mod address;
mod encoding;

pub use address::{parse, Address};
#[cfg(target_os = "android")]
pub(crate) use encoding::order_with;

use super::keyrules;
use encoding::{decode_uri_component, pairs, sort_by_name};

/// Every file of the cache folder starts with this and a `-`.
const PREFIX: &str = "react-native-cache-video";

/// Stands, through the decoding, for a `#` that the address wrote as `%23`: a
/// character of the private use area, as it is encoded.
const HASH: &str = "%EE%80%A3";

/// `address` with each `%23` before its fragment kept apart. The address is
/// decoded before it is parsed, as JavaScript did it, and a `#` decoded there
/// would start a fragment, so that what follows it named no file. Every other
/// address is left as it is, and so keeps its name.
fn keeping_hashes(address: &str) -> Cow<'_, str> {
    let (front, fragment) = address.split_at(address.find('#').unwrap_or(address.len()));
    match front.contains("%23") {
        true => Cow::Owned(front.replace("%23", HASH) + fragment),
        false => Cow::Borrowed(address),
    }
}

/// The path's extension without its dot, or nothing.
pub(crate) fn extension(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    name.rsplit_once('.').map_or("", |(_, extension)| extension)
}

/// The hash of `hashFileName`: 32 bits over UTF-16 code units.
fn hash(identity: &str) -> String {
    let hash = identity.encode_utf16().fold(0i32, |hash, unit| {
        hash.wrapping_shl(5)
            .wrapping_sub(hash)
            .wrapping_add(i32::from(unit))
    });
    format!("{:X}", hash.unsigned_abs())
}

/// The name of the file that caches `address`, without folder and prefix, or
/// `None` when no cache key can be derived from it. Query parameters named in
/// `denylist`, and `X-Amz-*` ones, are not part of the key, and the key rules in
/// force (see `keyrules`) are applied.
pub fn file_name(address: &str, denylist: &[String]) -> Option<String> {
    let rules = keyrules::current();
    file_name_with(address, denylist, rules.as_deref()).map(|(name, _)| name)
}

/// As `file_name`, with the given rules (none: the key of the previous version)
/// and the positions of the rules that changed the key's parts.
pub fn file_name_with(
    address: &str,
    denylist: &[String],
    rules: Option<&keyrules::KeyRules>,
) -> Option<(String, Vec<usize>)> {
    let kept_apart = keeping_hashes(address);
    let url = parse(&decode_uri_component(&kept_apart)?)?;
    let mut parts = keyrules::Parts {
        host: url.host.clone(),
        path: url.path.clone(),
        pairs: pairs(&url.query),
    };
    let applied = rules.map_or_else(Vec::new, |rules| rules.apply(&mut parts));
    let denied: Vec<String> = denylist.iter().map(|name| name.to_lowercase()).collect();
    let mut kept = parts.pairs;
    kept.retain(|(name, _)| {
        let name = name.to_lowercase();
        !name.starts_with("x-amz-") && !denied.contains(&name)
    });
    // JavaScript orders the names with `localeCompare`, the platform's order.
    sort_by_name(&mut kept);

    let query: Vec<String> = kept.iter().map(|(n, v)| format!("{n}={v}")).collect();
    let separator = if query.is_empty() { "" } else { "?" };
    let hash = hash(&format!(
        "{}{}{separator}{}",
        parts.host,
        parts.path,
        query.join("&")
    ));
    // The extension is the address's own: a rule does not change the file type.
    let mut own = extension(&url.path);
    if matches!(kept_apart, Cow::Owned(_)) {
        own = own.split(HASH).next().unwrap_or(own);
    }
    let name = match own {
        "" => hash,
        extension => format!("{hash}.{extension}"),
    };
    Some((name, applied))
}

/// Where the file called `name` lives in `folder`.
pub fn file_in(folder: &Path, name: &str) -> PathBuf {
    folder.join(format!("{PREFIX}-{name}"))
}

/// The name, without folder and prefix, of the file called `file`.
pub(crate) fn key_in(file: &str) -> Option<&str> {
    file.strip_prefix(PREFIX)?.strip_prefix('-')
}

/// A relative playlist line without its query, when it has one: JavaScript's
/// `absoluteURL` drops it, so JavaScript names that file without it. `None`
/// for every line JavaScript names as written.
pub(crate) fn without_query(reference: &str) -> Option<&str> {
    let (before, after) = reference.split_at(reference.find(['?', '#'])?);
    let first = before.split('/').next().unwrap_or(before);
    let relative = !before.is_empty() && !before.starts_with('/') && !first.contains(':');
    (relative && after.starts_with('?')).then_some(before)
}

/// The name of the file that `name` keeps a part of, as `part_of` names parts;
/// `name` itself for any other.
pub(crate) fn whole_of(name: &str) -> String {
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) => (stem, format!(".{extension}")),
        None => (name, String::new()),
    };
    let number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    let cut = |text: &'_ str| {
        let (front, last) = text.rsplit_once('-')?;
        number(last).then_some(front.len())
    };
    match cut(stem).and_then(|at| cut(&stem[..at])) {
        Some(at) => format!("{}{extension}", &stem[..at]),
        None => name.to_string(),
    }
}

/// The bytes `from` to `to`, both included, of a file, and where they are kept.
pub(crate) struct Part {
    pub file: PathBuf,
    pub from: u64,
    pub to: u64,
}

/// The part of `file` that a `bytes=a-b` range names, kept as JavaScript's
/// `absoluteFilePath` names it. `None` for any other range.
pub(crate) fn part_of(file: &Path, range: &str) -> Option<Part> {
    let number = |text: &str| {
        let digits = text.bytes().all(|b| b.is_ascii_digit());
        text.parse::<u64>().ok().filter(|_| digits)
    };
    let (first, last) = range.strip_prefix("bytes=")?.split_once('-')?;
    let (from, to) = (number(first)?, number(last)?);
    if from > to {
        return None;
    }
    let name = file.file_name()?.to_str()?;
    let file = file.with_file_name(match name.rsplit_once('.') {
        Some((stem, extension)) => format!("{stem}-{first}-{last}.{extension}"),
        None => format!("{name}-{first}-{last}"),
    });
    Some(Part { file, from, to })
}
