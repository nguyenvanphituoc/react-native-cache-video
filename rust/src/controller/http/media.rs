//! Answers a request for anything but a playlist: from disk, else from the one
//! download of that file, else straight from the origin.

use std::io::{Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Arc;

use hyper::header::{HeaderValue, RANGE};
use hyper::{HeaderMap, Method, Response, StatusCode};

use crate::model::download::{
    fetch, is_mp4, name_of, parse_range, span, too_large, Asked, Download, Found, Listed, Reader,
    Unended, Wanted,
};
use crate::model::origin::OriginError;
use crate::model::policy::cache_name;
use crate::model::prefetch::Failure;
use crate::model::Core;
use crate::view::http::media::{
    content_type, follow, following, from_file, held, partial, relayed, stored, unsatisfiable,
};
use crate::view::http::{origin_error, refused, text, Body};

/// Answers a request for anything but a playlist.
pub(crate) async fn answer(
    core: Arc<Core>,
    method: Method,
    address: String,
    file: Option<PathBuf>,
    headers: HeaderMap,
    request: u64,
) -> Response<Body> {
    let kind = content_type(&address, core.names.in_fmp4(&address));
    let mut headers = headers;
    if method == Method::GET && file.is_some() && is_mp4(&core, &address) {
        // An MP4 is kept whole: a range is cut from the file, never fetched.
        if let Some(range) = headers.remove(RANGE) {
            let whole = file.unwrap_or_default();
            return mp4_range(core, address, whole, headers, request, range, kind).await;
        }
    }
    let Some(whole) = file else {
        return pass_through(&core, method, &address, headers, kind).await;
    };
    let part = match headers.get(RANGE) {
        None => None,
        // An open range, several ranges and anything unreadable are the
        // origin's to answer, and nothing of the answer is kept.
        Some(range) => match range
            .to_str()
            .ok()
            .and_then(|range| cache_name::part_of(&whole, range))
        {
            Some(part) => Some(part),
            None => return pass_through(&core, method, &address, headers, kind).await,
        },
    };
    let wanted = Wanted { whole, part };
    if method != Method::GET {
        return match wanted.on_disk() {
            Some(found) => stored(found.handle, found.bytes, found.span, kind),
            None => pass_through(&core, method, &address, headers, kind).await,
        };
    }

    match join(&core, wanted, &address, &headers, request, 0, true) {
        Source::Disk(found) => read_out(&core, found, kind),
        Source::Download(reader) => follow(reader, kind).await,
        Source::Origin => pass_through(&core, method, &address, headers, kind).await,
    }
}

/// Where a `GET` is answered from.
enum Source {
    Disk(Found),
    Download(Reader),
    /// A download whose first bytes are no longer at hand.
    Origin,
}

/// The download of `wanted` that is in progress, else its file on disk, else a
/// download started now. A reader of a download starts at byte `from`; a
/// `player` holds prefetch off until the download ends.
fn join(
    core: &Arc<Core>,
    wanted: Wanted,
    address: &str,
    headers: &HeaderMap,
    request: u64,
    from: u64,
    player: bool,
) -> Source {
    let live = || player.then(|| core.players.enter());
    let source = |reader: Option<Reader>| reader.map_or(Source::Origin, Source::Download);
    // One lock over the look-up, the disk and the start: a request sees either
    // the download or the file it leaves behind.
    let mut flights = core.flights.lock();
    if let Some(download) = flights.get(wanted.file()) {
        // A stopped one gives nothing more: it is as good as gone.
        if let Ok(reader) = download.reader(from, live()) {
            return source(reader);
        }
    }
    if let Some(found) = wanted.on_disk() {
        return Source::Disk(found);
    }
    let (feed, download) = Download::new();
    let reader = download.reader(from, live());
    flights.insert(wanted.file().to_path_buf(), download.clone());
    let listed = Listed {
        core: Arc::clone(core),
        file: wanted.file().to_path_buf(),
        writing: name_of(wanted.file()).map(|name| core.journal.download(name)),
        download: download.clone(),
    };
    let task = tokio::spawn(fetch(
        listed,
        wanted.part,
        address.to_string(),
        headers.clone(),
        feed,
        request,
    ));
    download.run_by(task.abort_handle());
    source(reader.ok().flatten())
}

/// Has a file of a video on disk, as prefetch wants it: it waits on the
/// download in progress, or starts one that stops when nobody reads it.
pub(crate) async fn warm(
    core: Arc<Core>,
    address: String,
    file: PathBuf,
    headers: HeaderMap,
    request: u64,
) -> Result<(), Failure> {
    let wanted = Wanted {
        whole: file,
        part: None,
    };
    let joined = join(&core, wanted, &address, &headers, request, 0, false);
    let Source::Download(mut reader) = joined else {
        return Ok(());
    };
    if let Err((status, _)) = reader.head().await {
        return Err(Failure {
            reason: "origin-status",
            status: status.as_u16(),
        });
    }
    match reader.length().await {
        // Played as far as it came, and not kept.
        Ok(_) | Err(Unended::Closed) => Ok(()),
        Err(_) => Err(Failure::of("cut-off")),
    }
}

/// The answer from what was found on disk, told to the journal.
fn read_out(core: &Core, found: Found, kind: &'static str) -> Response<Body> {
    let response = stored(found.handle, found.bytes, found.span, kind);
    let mut hold = None;
    if let Some(name) = name_of(&found.file) {
        core.journal.found(name, found.bytes, found.total);
        hold = core.journal.hold_file(name);
    }
    // The video is in use while the file is being read out.
    match hold {
        Some(hold) => held(response, hold),
        None => response,
    }
}

/// The origin's answer as it arrives; nothing is kept.
async fn pass_through(
    core: &Core,
    method: Method,
    address: &str,
    headers: HeaderMap,
    kind: &'static str,
) -> Response<Body> {
    // A player's request: no prefetch starts before its answer is read.
    let live = (method == Method::GET).then(|| core.players.enter());
    let answer = match core.origin.request(method, address, headers).await {
        Ok(answer) if answer.status.is_success() => answer,
        Ok(answer) => return origin_error(answer.status),
        Err(error) => return refused(error),
    };
    let limit = core.origin.file_limit();
    if too_large(&answer, limit) {
        return refused(OriginError::TooLarge);
    }
    held(relayed(answer, limit, kind), live)
}

/// A range of an MP4: the file is downloaded whole, once, and the range is
/// answered from it as soon as its bytes are there; the origin sees the range
/// only when the download cannot serve it.
async fn mp4_range(
    core: Arc<Core>,
    address: String,
    whole: PathBuf,
    mut headers: HeaderMap,
    request: u64,
    range: HeaderValue,
    kind: &'static str,
) -> Response<Body> {
    let asked = parse_range(&range);
    let from = match asked {
        Asked::From(first, _) => first,
        _ => 0,
    };
    let wanted = Wanted { whole, part: None };
    let answered = match join(&core, wanted, &address, &headers, request, from, true) {
        Source::Disk(found) => Some(cut(&core, found, &asked, kind)),
        Source::Download(reader) => cut_download(reader, &asked, kind).await,
        Source::Origin => None,
    };
    match answered {
        Some(response) => response,
        None => {
            headers.insert(RANGE, range);
            pass_through(&core, Method::GET, &address, headers, kind).await
        }
    }
}

/// The range of a file that is complete on disk.
fn cut(core: &Core, found: Found, asked: &Asked, kind: &'static str) -> Response<Body> {
    let (mut file, size) = (found.handle, found.bytes);
    let name = name_of(&found.file);
    if let Some(name) = name {
        core.journal.found(name, size, None);
    }
    let hold = name.and_then(|name| core.journal.hold_file(name));
    let response = match span(asked, size) {
        Err(()) => unsatisfiable(size),
        Ok(None) => from_file(file, size, kind),
        Ok(Some((first, last))) => match file.seek(SeekFrom::Start(first)) {
            Ok(_) => partial(file, first, last, size, kind),
            Err(_) => text(StatusCode::INTERNAL_SERVER_ERROR, "rncv-core: read failed"),
        },
    };
    match hold {
        Some(hold) => held(response, hold),
        None => response,
    }
}

/// The range of a file that is still downloading; `None` when only the origin
/// can answer it.
async fn cut_download(
    mut reader: Reader,
    asked: &Asked,
    kind: &'static str,
) -> Option<Response<Body>> {
    if matches!(asked, Asked::Whole) {
        return Some(follow(reader, kind).await);
    }
    let answered = match reader.head().await {
        Ok(answered) => answered,
        Err((status, message)) => return Some(text(status, &message)),
    };
    let cut_off = || text(StatusCode::BAD_GATEWAY, "rncv-core: origin cut off");
    // Without a length from the origin, only the end of the body gives it.
    let total = match answered.announced {
        Some(total) => total,
        None => match reader.length().await {
            Ok(total) => total,
            Err(Unended::Cut) => return Some(cut_off()),
            // The origin is asked for the range instead.
            Err(Unended::NotHeld | Unended::Closed) => return None,
        },
    };
    let Ok(Some((first, last))) = span(asked, total) else {
        return Some(unsatisfiable(total));
    };
    reader.skip_to(first);
    // Answered only once there is a byte to send: a download that fails
    // before that is an error answer.
    Some(if reader.arrived().await {
        following(reader, first, last, total, kind)
    } else {
        cut_off()
    })
}
