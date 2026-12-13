//! Cache file names, the same as the JavaScript library derives them
//! (`src/Utils/cacheKeyPolicy.ts`), so that both proxies share one cache folder.
//!
//! JavaScript parses addresses with `whatwg-url-without-unicode`, which keeps
//! the host as written (no lower-casing, no punycode). That is why this module
//! has its own parser for `http` and `https` addresses instead of using the one
//! the download client uses.

use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};

/// Every file of the cache folder starts with this and a `-`.
const PREFIX: &str = "react-native-cache-video";

/// The parts of a web address, as the JavaScript `URL` reports them.
#[derive(Debug, PartialEq, Eq)]
pub struct Address {
    /// `http` or `https`.
    pub scheme: String,
    /// Host and, unless it is the default one, port.
    pub host: String,
    /// Percent-encoded, with dot segments resolved.
    pub path: String,
    /// The query as written, without `?`.
    pub query: String,
}

pub fn parse(address: &str) -> Option<Address> {
    let trimmed: String = address
        .trim_matches(|c: char| c <= ' ')
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .collect();
    let (scheme, rest) = trimmed.split_once(':')?;
    let scheme = scheme.to_ascii_lowercase();
    let default_port = match scheme.as_str() {
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let rest = rest.trim_start_matches(['/', '\\']);
    let end = rest.find(['/', '\\', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let host_and_port = authority.rsplit_once('@').map_or(authority, |(_, h)| h);
    let host = host_of(host_and_port, default_port)?;

    let tail = tail.split_once('#').map_or(tail, |(before, _)| before);
    let (path, query) = tail.split_once('?').unwrap_or((tail, ""));
    Some(Address {
        scheme,
        host,
        path: path_of(path),
        query: query.to_string(),
    })
}

fn host_of(host_and_port: &str, default_port: u16) -> Option<String> {
    // The port starts at the first colon outside the brackets of an IPv6 host.
    let after_brackets = match host_and_port.starts_with('[') {
        true => host_and_port.find(']').map_or(0, |at| at + 1),
        false => 0,
    };
    let (host, port) = match host_and_port[after_brackets..].find(':') {
        Some(at) => {
            let at = after_brackets + at;
            (&host_and_port[..at], &host_and_port[at + 1..])
        }
        None => (host_and_port, ""),
    };
    if host.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port = match port {
        "" => None,
        digits => Some(digits.parse::<u16>().ok()?),
    };

    let host = match host.strip_prefix('[') {
        Some(inside) => ipv6(inside.strip_suffix(']')?)?,
        None => domain(host)?,
    };
    Some(match port {
        Some(port) if port != default_port => format!("{host}:{port}"),
        _ => host,
    })
}

fn ipv6(text: &str) -> Option<String> {
    let segments = text.parse::<Ipv6Addr>().ok()?.segments();
    // The first longest run of two or more zeros is written as `::`.
    let (mut start, mut length) = (0, 0);
    let mut run = 0;
    for (at, segment) in segments.iter().enumerate() {
        run = if *segment == 0 { run + 1 } else { 0 };
        if run > length && run > 1 {
            (start, length) = (at + 1 - run, run);
        }
    }
    let hex = |part: &[u16]| {
        let words: Vec<String> = part.iter().map(|s| format!("{s:x}")).collect();
        words.join(":")
    };
    Some(match length {
        0 => format!("[{}]", hex(&segments)),
        _ => format!(
            "[{}::{}]",
            hex(&segments[..start]),
            hex(&segments[start + length..])
        ),
    })
}

fn domain(host: &str) -> Option<String> {
    let domain = lossy(&percent_decode(host.as_bytes()));
    const FORBIDDEN: [char; 12] = [
        '\0', '\t', '\n', '\r', ' ', '#', '%', '/', ':', '?', '@', '[',
    ];
    if domain.contains(FORBIDDEN) || domain.contains(['\\', ']']) {
        return None;
    }
    ipv4(domain)
}

/// A domain written as an IPv4 address in any of its forms is serialised as
/// four decimal numbers; anything else stays as it is.
fn ipv4(domain: String) -> Option<String> {
    let mut parts: Vec<&str> = domain.split('.').collect();
    if parts.len() > 1 && parts.last() == Some(&"") {
        parts.pop();
    }
    if parts.len() > 4 {
        return Some(domain);
    }
    let mut numbers = Vec::new();
    for part in parts {
        let (digits, radix) = match part.as_bytes() {
            [b'0', b'x' | b'X', ..] => (&part[2..], 16),
            [b'0', _, ..] => (&part[1..], 8),
            [] => return Some(domain),
            _ => (part, 10),
        };
        let mut number = 0u64;
        for digit in digits.chars() {
            let Some(value) = digit.to_digit(radix) else {
                return Some(domain);
            };
            number = number
                .saturating_mul(u64::from(radix))
                .saturating_add(u64::from(value));
        }
        numbers.push(number);
    }
    let last = numbers.pop()?;
    if numbers.iter().any(|n| *n > 255) || last >= 256u64.pow(4 - numbers.len() as u32) {
        return None;
    }
    let mut value = last;
    for (at, number) in numbers.iter().enumerate() {
        value += number << (8 * (3 - at));
    }
    let [.., a, b, c, d] = value.to_be_bytes();
    Some(format!("{a}.{b}.{c}.{d}"))
}

/// `path` is what stands between the host and the query, possibly empty.
fn path_of(path: &str) -> String {
    let path = path.strip_prefix(['/', '\\']).unwrap_or(path);
    let mut segments: Vec<String> = Vec::new();
    let mut parts = path.split(['/', '\\']).peekable();
    while let Some(part) = parts.next() {
        let last = parts.peek().is_none();
        match part.to_ascii_lowercase().as_str() {
            ".." | "%2e." | ".%2e" | "%2e%2e" => {
                segments.pop();
                if last {
                    segments.push(String::new());
                }
            }
            "." | "%2e" => {
                if last {
                    segments.push(String::new());
                }
            }
            _ => segments.push(encode_path_segment(part)),
        }
    }
    format!("/{}", segments.join("/"))
}

fn encode_path_segment(segment: &str) -> String {
    let mut encoded = String::new();
    for byte in segment.bytes() {
        if byte <= b' ' || byte > b'~' || b"\"<>`#?{}".contains(&byte) {
            encoded.push_str(&format!("%{byte:02X}"));
        } else {
            encoded.push(char::from(byte));
        }
    }
    encoded
}

fn hex_pair(bytes: &[u8]) -> Option<u8> {
    let high = char::from(*bytes.first()?).to_digit(16)?;
    let low = char::from(*bytes.get(1)?).to_digit(16)?;
    u8::try_from(high * 16 + low).ok()
}

/// Decodes what can be decoded and keeps every other `%`.
fn percent_decode(input: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(input.len());
    let mut at = 0;
    while at < input.len() {
        match hex_pair(&input[at + 1..]) {
            Some(byte) if input[at] == b'%' => {
                output.push(byte);
                at += 3;
            }
            _ => {
                output.push(input[at]);
                at += 1;
            }
        }
    }
    output
}

/// UTF-8 as the JavaScript `Buffer` reads it: one replacement character for
/// every byte that is not part of a valid sequence.
fn lossy(mut bytes: &[u8]) -> String {
    let mut text = String::new();
    loop {
        match std::str::from_utf8(bytes) {
            Ok(valid) => {
                text.push_str(valid);
                return text;
            }
            Err(error) => {
                let (valid, rest) = bytes.split_at(error.valid_up_to());
                text.push_str(&String::from_utf8_lossy(valid));
                text.push(char::REPLACEMENT_CHARACTER);
                bytes = &rest[1..];
            }
        }
    }
}

/// JavaScript's `decodeURIComponent`: `None` where it would throw.
fn decode_uri_component(text: &str) -> Option<String> {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('%') {
        output.push_str(&rest[..at]);
        rest = &rest[at..];
        let first = hex_pair(&rest.as_bytes()[1..])?;
        let length = match first {
            0x00..=0x7F => 1,
            0xC2..=0xDF => 2,
            0xE0..=0xEF => 3,
            0xF0..=0xF4 => 4,
            _ => return None,
        };
        let mut sequence = vec![first];
        for index in 1..length {
            let escape = rest.as_bytes().get(index * 3..)?;
            if escape.first() != Some(&b'%') {
                return None;
            }
            sequence.push(hex_pair(&escape[1..])?);
        }
        output.push_str(std::str::from_utf8(&sequence).ok()?);
        rest = &rest[length * 3..];
    }
    output.push_str(rest);
    Some(output)
}

/// Name and value pairs of a query, as `URLSearchParams` reads them.
fn pairs(query: &str) -> Vec<(String, String)> {
    let decode = |part: &str| lossy(&percent_decode(part.replace('+', " ").as_bytes()));
    query
        .split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (name, value) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(name), decode(value))
        })
        .collect()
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
    let rules = crate::keyrules::current();
    file_name_with(address, denylist, rules.as_deref()).map(|(name, _)| name)
}

/// As `file_name`, with the given rules (none: the key of the previous version)
/// and the positions of the rules that changed the key's parts.
pub fn file_name_with(
    address: &str,
    denylist: &[String],
    rules: Option<&crate::keyrules::KeyRules>,
) -> Option<(String, Vec<usize>)> {
    let url = parse(&decode_uri_component(address)?)?;
    let mut parts = crate::keyrules::Parts {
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
    #[cfg(target_os = "android")]
    crate::android::sort_by_name(&mut kept);
    #[cfg(not(target_os = "android"))]
    crate::ios::sort_by_name(&mut kept);

    let query: Vec<String> = kept.iter().map(|(n, v)| format!("{n}={v}")).collect();
    let separator = if query.is_empty() { "" } else { "?" };
    let hash = hash(&format!(
        "{}{}{separator}{}",
        parts.host,
        parts.path,
        query.join("&")
    ));
    // The extension is the address's own: a rule does not change the file type.
    let name = match extension(&url.path) {
        "" => hash,
        extension => format!("{hash}.{extension}"),
    };
    Some((name, applied))
}

/// Where the file called `name` lives in `folder`.
pub fn file_in(folder: &Path, name: &str) -> PathBuf {
    folder.join(format!("{PREFIX}-{name}"))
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
