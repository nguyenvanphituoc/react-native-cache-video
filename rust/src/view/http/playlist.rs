//! The playlist as the player is given it: every address of it pointed at the
//! server. Only addresses change.

use hyper::body::Bytes;
use hyper::header::CONTENT_TYPE;
use hyper::Response;

use super::{full, set, Body};
use crate::model::download::Answered;
use crate::model::playlist::{absolute, Reference};
use crate::model::policy::cache_name::{self, Address};
use crate::model::{ORIGIN_PARAMETER, SECRET_PARAMETER};

const PLAYLIST_TYPE: &str = "application/vnd.apple.mpegurl";

/// The answer that carries a rewritten playlist.
pub(crate) fn served(body: String) -> Response<Body> {
    let mut response = full(body.into());
    set(&mut response, CONTENT_TYPE, PLAYLIST_TYPE);
    response
}

/// A successful answer that is no playlist is passed on as it is.
pub(crate) fn unchanged(answered: &Answered, body: Bytes) -> Response<Body> {
    let mut response = full(body);
    *response.status_mut() = answered.status;
    if let Some(kind) = &answered.content_type {
        response.headers_mut().insert(CONTENT_TYPE, kind.clone());
    }
    response
}

/// Points every address of the playlist at the server on `port`. Only
/// addresses change: segment lines, and `URI` attributes of tags.
pub fn rewrite(text: &str, base: &Address, port: u16) -> String {
    rewrite_collecting(text, base, (port, None), &mut Vec::new())
}

/// The port of the server and, when it is guarded, its secret.
type Proxy<'a> = (u16, Option<&'a str>);

/// As `rewrite`, also giving the addresses it rewrote in `found`.
pub(crate) fn rewrite_collecting(
    text: &str,
    base: &Address,
    server: Proxy,
    found: &mut Vec<Reference>,
) -> String {
    let lines: Vec<String> = text
        .split('\n')
        .map(|line| {
            let (line, end) = match line.strip_suffix('\r') {
                Some(line) => (line, "\r"),
                None => (line, ""),
            };
            let rewritten = if line.trim().is_empty() {
                None
            } else if line.starts_with('#') {
                Some(rewrite_attributes(line, base, server, found))
            } else {
                proxied(line.trim(), base, server, found)
            };
            format!("{}{end}", rewritten.as_deref().unwrap_or(line))
        })
        .collect();
    lines.join("\n")
}

fn rewrite_attributes(
    line: &str,
    base: &Address,
    server: Proxy,
    found: &mut Vec<Reference>,
) -> String {
    let Some(colon) = line.find(':') else {
        return line.to_string();
    };
    let mut output = String::new();
    let mut copied = 0;
    let mut at = colon + 1;
    while let Some(equals) = line[at..].find('=') {
        let name = line[at..at + equals].trim();
        let value = at + equals + 1;
        let end = match line[value..].strip_prefix('"') {
            // A quoted value may hold commas and `=`.
            Some(quoted) => {
                let Some(length) = quoted.find('"') else {
                    break;
                };
                if name == "URI" {
                    if let Some(address) = proxied(&quoted[..length], base, server, found) {
                        output.push_str(&line[copied..value + 1]);
                        output.push_str(&address);
                        copied = value + 1 + length;
                    }
                }
                value + length + 2
            }
            None => value,
        };
        let Some(comma) = line[end..].find(',') else {
            break;
        };
        at = end + comma + 1;
    }
    output.push_str(&line[copied..]);
    output
}

/// The address the player is given for `reference`, in the form of the
/// JavaScript proxy. `None` leaves the reference as it is (another scheme).
fn proxied(
    reference: &str,
    base: &Address,
    (port, secret): Proxy,
    found: &mut Vec<Reference>,
) -> Option<String> {
    let address = absolute(reference, base)?;
    let path = cache_name::parse(&address)?.path;
    let parameters = [(ORIGIN_PARAMETER, address.as_str())]
        .into_iter()
        .chain(secret.map(|secret| (SECRET_PARAMETER, secret)));
    let query = reqwest::Url::parse_with_params("http://127.0.0.1", parameters)
        .ok()?
        .query()?
        .to_string();
    found.push((reference.to_string(), address));
    Some(format!("http://127.0.0.1:{port}{path}?{query}"))
}
