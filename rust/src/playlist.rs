//! Playlists. The file on disk holds the origin's own text, so it fits any
//! port and secret; addresses are rewritten each time it is served.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard, PoisonError};

use hyper::body::Bytes;
use hyper::header::{CONTENT_TYPE, RANGE};
use hyper::{HeaderMap, Method, Response, StatusCode};

use crate::cache_name::{self, Address};
use crate::download::{self, Answered};
use crate::origin::OriginError;
use crate::registry::Writing;
use crate::server::{self, Body, Core};

const PLAYLIST_TYPE: &str = "application/vnd.apple.mpegurl";
/// A playlist is held whole to be rewritten, so it has a limit of its own.
const PLAYLIST_LIMIT: usize = 8 * 1024 * 1024;

/// One address of a playlist: the line or attribute as written, and the
/// origin address it stands for.
type Found = (String, String);

/// What the served playlists said about their addresses.
#[derive(Default)]
pub(crate) struct Names(Mutex<Learnt>);

#[derive(Default)]
struct Learnt {
    /// The addresses whose cache name is not their own. The JavaScript proxy
    /// names a relative line without its query, so the file of such an address
    /// takes that name and both proxies find it. The origin is still asked for
    /// the address with its query.
    names: HashMap<String, String>,
    /// The addresses of playlists with an `EXT-X-MAP`: fragmented MP4.
    fmp4: HashSet<String>,
}

impl Names {
    fn lock(&self) -> MutexGuard<'_, Learnt> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn get(&self, address: &str) -> Option<String> {
        self.lock().names.get(address).cloned()
    }

    pub fn in_fmp4(&self, address: &str) -> bool {
        self.lock().fmp4.contains(address)
    }

    fn learn(&self, found: &[Found], base: &Address, denylist: &[String], fmp4: bool) {
        let named: Vec<_> = found
            .iter()
            .map(|(reference, address)| {
                let own = cache_name::file_name(address, denylist);
                let javascript = cache_name::without_query(reference)
                    .and_then(|cut| absolute(cut, base))
                    .and_then(|cut| cache_name::file_name(&cut, denylist));
                (address, own, javascript)
            })
            .collect();
        // Lines whose queries tell them apart must not share one file: a name
        // that two different files of this playlist would take is not taken.
        let mut users: HashMap<&str, &str> = HashMap::new();
        let mut shared = HashSet::new();
        for (address, own, javascript) in &named {
            let file = own.as_deref().unwrap_or(address);
            if let Some(name) = javascript.as_deref().or(own.as_deref()) {
                if *users.entry(name).or_insert(file) != file {
                    shared.insert(name);
                }
            }
        }
        let mut learnt = self.lock();
        // The last playlist served decides.
        for (address, own, javascript) in &named {
            match javascript {
                Some(name) if Some(name) != own.as_ref() && !shared.contains(name.as_str()) => {
                    learnt.names.insert((*address).clone(), name.clone());
                }
                _ => {
                    learnt.names.remove(*address);
                }
            }
            if fmp4 {
                learnt.fmp4.insert((*address).clone());
            } else {
                learnt.fmp4.remove(*address);
            }
        }
    }
}

/// Answers a request for the playlist at `address`, cached under `name`. When
/// the origin gives no playlist, a stored copy serves.
pub(crate) async fn answer(
    core: &Core,
    address: &str,
    base: &Address,
    name: &str,
    mut headers: HeaderMap,
) -> Response<Body> {
    // The whole playlist is needed to rewrite and to keep it.
    headers.remove(RANGE);
    let file = core
        .cache
        .as_ref()
        .map(|cache| cache_name::file_in(&cache.folder, name));
    // Taken before the origin is asked: a cancel from here on voids the write.
    let writing = file
        .as_deref()
        .and_then(download::name_of)
        .map(|name| core.journal.playlist(name));

    let failure = match core.origin.request(Method::GET, address, headers).await {
        Ok(answer) if answer.status().is_success() => {
            let answered = Answered::of(&answer);
            match whole_body(answer).await {
                Ok(body) => {
                    let Some(text) = playlist_text(&body) else {
                        return unchanged(&answered, body);
                    };
                    if let (Some(file), Some(writing)) = (&file, &writing) {
                        let length = body.len() as u64;
                        // A playlist that cannot be written is still served.
                        writing.fresh(length, || {
                            answered.is_whole_file(length) && download::store(file, &body)
                        });
                    }
                    return rewritten(core, text, base, writing.as_ref());
                }
                Err(failure) => failure,
            }
        }
        Ok(answer) => server::origin_error(answer.status()),
        Err(error) => server::refused(error),
    };

    let stored = file.and_then(|file| std::fs::read(file).ok());
    match stored.as_deref().and_then(playlist_text) {
        Some(text) => {
            if let Some(writing) = &writing {
                writing.stale(text.len() as u64);
            }
            rewritten(core, text, base, writing.as_ref())
        }
        None => {
            if let Some(writing) = &writing {
                writing.failed();
            }
            failure
        }
    }
}

/// The body of a playlist answer, or why there is none.
async fn whole_body(mut answer: reqwest::Response) -> Result<Bytes, Response<Body>> {
    let announced = answer.content_length().unwrap_or(0);
    if announced > PLAYLIST_LIMIT as u64 {
        return Err(server::refused(OriginError::TooLarge));
    }
    let mut body = Vec::with_capacity(announced as usize);
    loop {
        match answer.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= PLAYLIST_LIMIT => {
                body.extend_from_slice(&chunk)
            }
            Ok(Some(_)) => return Err(server::refused(OriginError::TooLarge)),
            Ok(None) => return Ok(body.into()),
            Err(_) => {
                return Err(server::text(
                    StatusCode::BAD_GATEWAY,
                    "rncv-core: origin cut off",
                ))
            }
        }
    }
}

fn playlist_text(body: &[u8]) -> Option<&str> {
    let text = std::str::from_utf8(body).ok()?;
    // One byte order mark may open the file; the text goes on without it.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    text.starts_with("#EXTM3U").then_some(text)
}

/// A successful answer that is no playlist is passed on as it is.
fn unchanged(answered: &Answered, body: Bytes) -> Response<Body> {
    let mut response = server::full(body);
    *response.status_mut() = answered.status;
    if let Some(kind) = &answered.content_type {
        response.headers_mut().insert(CONTENT_TYPE, kind.clone());
    }
    response
}

fn rewritten(core: &Core, text: &str, base: &Address, writing: Option<&Writing>) -> Response<Body> {
    let mut found = Vec::new();
    let server = (core.port, core.secret.as_deref());
    let body = rewrite_collecting(text, base, server, &mut found);
    if let Some(cache) = &core.cache {
        let fmp4 = text.lines().any(|line| line.starts_with("#EXT-X-MAP:"));
        core.names.learn(&found, base, &cache.denylist, fmp4);
        if let Some(writing) = writing {
            writing.lists(listed(core, &found, cache));
        }
    }
    let mut response = server::full(body.into());
    server::set(&mut response, CONTENT_TYPE, PLAYLIST_TYPE);
    response
}

/// The file names of the playlists among `found`, as a request for them will
/// take them.
fn listed(core: &Core, found: &[Found], cache: &server::Cache) -> Vec<String> {
    found
        .iter()
        .filter(|(_, address)| {
            cache_name::parse(address)
                .is_some_and(|url| cache_name::extension(&url.path).eq_ignore_ascii_case("m3u8"))
        })
        .filter_map(|(_, address)| {
            core.names
                .get(address)
                .or_else(|| cache_name::file_name(address, &cache.denylist))
        })
        .filter_map(|name| {
            download::name_of(&cache_name::file_in(&cache.folder, &name)).map(String::from)
        })
        .collect()
}

/// Points every address of the playlist at the server on `port`. Only
/// addresses change: segment lines, and `URI` attributes of tags.
pub fn rewrite(text: &str, base: &Address, port: u16) -> String {
    rewrite_collecting(text, base, (port, None), &mut Vec::new())
}

/// The port of the server and, when it is guarded, its secret.
type Proxy<'a> = (u16, Option<&'a str>);

fn rewrite_collecting(text: &str, base: &Address, server: Proxy, found: &mut Vec<Found>) -> String {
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

fn rewrite_attributes(line: &str, base: &Address, server: Proxy, found: &mut Vec<Found>) -> String {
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
    found: &mut Vec<Found>,
) -> Option<String> {
    let address = absolute(reference, base)?;
    let path = cache_name::parse(&address)?.path;
    let parameters = [(server::ORIGIN_PARAMETER, address.as_str())]
        .into_iter()
        .chain(secret.map(|secret| (server::SECRET_PARAMETER, secret)));
    let query = reqwest::Url::parse_with_params("http://127.0.0.1", parameters)
        .ok()?
        .query()?
        .to_string();
    found.push((reference.to_string(), address));
    Some(format!("http://127.0.0.1:{port}{path}?{query}"))
}

fn absolute(reference: &str, base: &Address) -> Option<String> {
    if reference.is_empty() {
        return None;
    }
    let first = reference.split(['/', '?', '#']).next().unwrap_or(reference);
    if let Some((scheme, _)) = first.split_once(':') {
        let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
        return web.then(|| reference.to_string());
    }
    let Address {
        scheme, host, path, ..
    } = base;
    Some(if reference.starts_with("//") {
        format!("{scheme}:{reference}")
    } else if reference.starts_with('/') {
        format!("{scheme}://{host}{reference}")
    } else if reference.starts_with('?') {
        format!("{scheme}://{host}{path}{reference}")
    } else {
        let folder = &path[..=path.rfind('/').unwrap_or(0)];
        format!("{scheme}://{host}{folder}{reference}")
    })
}
