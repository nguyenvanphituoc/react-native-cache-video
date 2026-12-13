//! The parser of `http` and `https` addresses.

use std::net::Ipv6Addr;

use super::encoding::{lossy, percent_decode};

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
