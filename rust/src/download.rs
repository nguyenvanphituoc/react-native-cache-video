//! Segments and other files: served from disk, else downloaded once and passed
//! to every waiting player as the bytes arrive. Only a complete file of a
//! successful answer is kept, or, under its own name, the complete part that a
//! `bytes=a-b` range asked for. A download goes on when its player leaves. An
//! answer longer than the origin client's limit is refused, or cut when it did
//! not say its length.

use std::collections::{BTreeMap, HashMap};
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll};

use http_body_util::{BodyExt, Limited};
use hyper::body::{Body as HttpBody, Bytes, Frame, SizeHint};
use hyper::header::{
    HeaderName, HeaderValue, ACCEPT_RANGES, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE,
    CONTENT_TYPE, RANGE, TRANSFER_ENCODING,
};
use hyper::{HeaderMap, Method, Response, StatusCode};
use tokio::sync::{mpsc, watch};

use crate::cache_name::{self, Part};
use crate::index::Hold;
use crate::log;
use crate::origin::OriginError;
use crate::registry::Writing;
use crate::server::{self, Body, Core};

const READ_CHUNK: usize = 64 * 1024;
/// Leftovers of a stopped download. Never the JavaScript proxy's `.part`.
const TEMP_SUFFIX: &str = ".core.part";

/// The length of the whole resource, by the file that keeps a part of it. Of
/// the process, not of one server: a restart on a new port keeps them.
static TOTALS: Mutex<BTreeMap<PathBuf, u64>> = Mutex::new(BTreeMap::new());

fn totals() -> MutexGuard<'static, BTreeMap<PathBuf, u64>> {
    TOTALS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Tells the core how long the resource is that `part_file` keeps a part of.
/// A part whose total is not known is served as 200.
pub fn save_total(part_file: PathBuf, total: u64) {
    totals().insert(part_file, total);
}

/// Forgets the length of the whole resource that `part_file` kept a part of.
pub(crate) fn forget_total(part_file: &Path) {
    totals().remove(part_file);
}

/// What the origin said before the body.
#[derive(Clone)]
pub(crate) struct Answered {
    pub status: StatusCode,
    pub content_type: Option<HeaderValue>,
    content_range: Option<HeaderValue>,
    encoding: Option<HeaderValue>,
    announced: Option<u64>,
    chunked: bool,
}

impl Answered {
    pub fn of(answer: &reqwest::Response) -> Self {
        let headers = answer.headers();
        let text = |name: HeaderName| headers.get(name).and_then(|value| value.to_str().ok());
        Self {
            status: answer.status(),
            content_type: headers.get(CONTENT_TYPE).cloned(),
            content_range: headers.get(CONTENT_RANGE).cloned(),
            encoding: headers
                .get(CONTENT_ENCODING)
                .filter(|value| value.as_bytes() != b"identity")
                .cloned(),
            announced: text(CONTENT_LENGTH).and_then(|value| value.parse().ok()),
            chunked: text(TRANSFER_ENCODING)
                .is_some_and(|value| value.to_ascii_lowercase().contains("chunked")),
        }
    }

    /// Whether a body that ended after `received` bytes is the whole file.
    /// With neither a length nor chunks, a cut connection looks like the end.
    pub fn is_whole_file(&self, received: u64) -> bool {
        self.status == StatusCode::OK
            && self.encoding.is_none()
            && match self.announced {
                Some(announced) => announced == received,
                None => self.chunked,
            }
    }

    /// Whether a body that ended after `received` bytes is all of `part`; if
    /// so, the length of the whole resource, when the origin told it.
    fn is_part(&self, part: &Part, received: u64) -> Option<Option<u64>> {
        if self.status != StatusCode::PARTIAL_CONTENT || self.encoding.is_some() {
            return None;
        }
        let range = self.content_range.as_ref()?.to_str().ok()?;
        let (span, total) = range.strip_prefix("bytes ")?.split_once('/')?;
        let (first, last) = span.split_once('-')?;
        let (first, last) = (first.parse::<u64>().ok()?, last.parse::<u64>().ok()?);
        let total = total.parse::<u64>().ok();
        // A range that runs past the end is answered up to the end.
        let asked =
            first == part.from && (last == part.to || (last < part.to && total == Some(last + 1)));
        let complete = asked && last >= first && received.checked_sub(1) == Some(last - first);
        complete.then_some(total)
    }
}

/// The name a file of the cache folder is reported by.
pub(crate) fn name_of(file: &Path) -> Option<&str> {
    file.file_name()?.to_str()
}

/// An answer read from disk, and the file it was read from.
struct Found {
    response: Response<Body>,
    file: PathBuf,
    bytes: u64,
    /// For a part: the length of the whole resource, when known.
    total: Option<u64>,
}

/// What a request wants of one file: all of it, or the part a range names.
struct Wanted {
    whole: PathBuf,
    part: Option<Part>,
}

impl Wanted {
    /// The file a download of this becomes.
    fn file(&self) -> &Path {
        self.part.as_ref().map_or(&self.whole, |part| &part.file)
    }

    /// The answer from disk. A part comes from the file that keeps it, else
    /// it is cut from the whole file.
    fn on_disk(&self, kind: &'static str) -> Option<Found> {
        let found = |response, file: &Path, bytes, total| Found {
            response,
            file: file.to_path_buf(),
            bytes,
            total,
        };
        let whole_file = |(file, length)| {
            let response = from_file(file, length, kind);
            found(response, &self.whole, length, None)
        };
        let Some(part) = &self.part else {
            return open(&self.whole).map(whole_file);
        };
        let kept = open(&part.file);
        let total = totals().get(&part.file).copied();
        if let (Some((_, length)), Some(total)) = (&kept, total) {
            // A file longer than the range is not that part.
            if *length > 0 && *length - 1 <= part.to - part.from {
                let (file, length) = kept?;
                let last = part.from + length - 1;
                let response = partial(file, part.from, last, total, kind);
                return Some(found(response, &part.file, length, Some(total)));
            }
        }
        if let Some((mut file, size)) = open(&self.whole) {
            if part.from < size && file.seek(SeekFrom::Start(part.from)).is_ok() {
                let last = part.to.min(size - 1);
                let response = partial(file, part.from, last, size, kind);
                return Some(found(response, &self.whole, size, None));
            }
        }
        // As the JavaScript proxy answers a part without a total.
        kept.map(|(file, length)| {
            let response = from_file(file, length, kind);
            found(response, &part.file, length, None)
        })
    }
}

/// The same answer, which keeps the video in use until its body is dropped:
/// read to the end, or the player's connection gone.
fn held(response: Response<Body>, hold: Hold) -> Response<Body> {
    response.map(|body| Held { body, _hold: hold }.boxed_unsync())
}

struct Held {
    body: Body,
    _hold: Hold,
}

impl HttpBody for Held {
    type Data = Bytes;
    type Error = server::BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        Pin::new(&mut self.body).poll_frame(context)
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }

    fn size_hint(&self) -> SizeHint {
        self.body.size_hint()
    }
}

/// The 206 answer for the bytes `from` to `to`, read from where `file` stands.
fn partial(file: File, from: u64, to: u64, total: u64, kind: &'static str) -> Response<Body> {
    let mut response = from_file(file, to - from + 1, kind);
    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    if let Ok(range) = HeaderValue::try_from(format!("bytes {from}-{to}/{total}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// One download, as its readers see it.
#[derive(Default)]
struct Progress {
    head: Option<Result<Answered, (StatusCode, String)>>,
    chunks: Vec<Bytes>,
    /// `Some(false)` when the body did not arrive whole.
    end: Option<bool>,
}

/// The downloads in progress, by the file they will become.
#[derive(Default)]
pub(crate) struct Flights(Mutex<HashMap<PathBuf, watch::Receiver<Progress>>>);

impl Flights {
    fn lock(&self) -> MutexGuard<'_, HashMap<PathBuf, watch::Receiver<Progress>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Takes the download out of the list, however its task ends.
struct Listed {
    core: Arc<Core>,
    file: PathBuf,
    writing: Option<Writing>,
}

impl Drop for Listed {
    fn drop(&mut self) {
        self.core.flights.lock().remove(&self.file);
    }
}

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
        return match wanted.on_disk(kind) {
            Some(found) => found.response,
            None => pass_through(&core, method, &address, headers, kind).await,
        };
    }

    let progress = {
        // One lock over the look-up, the disk and the start: a request sees
        // either the download or the file it leaves behind.
        let mut flights = core.flights.lock();
        match flights.get(wanted.file()) {
            Some(progress) => progress.clone(),
            None => {
                if let Some(found) = wanted.on_disk(kind) {
                    let mut hold = None;
                    if let Some(name) = name_of(&found.file) {
                        core.journal.found(name, found.bytes, found.total);
                        hold = core.journal.hold_file(name);
                    }
                    // The video is in use while the file is being read out.
                    return match hold {
                        Some(hold) => held(found.response, hold),
                        None => found.response,
                    };
                }
                let (sender, receiver) = watch::channel(Progress::default());
                flights.insert(wanted.file().to_path_buf(), receiver.clone());
                let listed = Listed {
                    core: Arc::clone(&core),
                    file: wanted.file().to_path_buf(),
                    writing: name_of(wanted.file()).map(|name| core.journal.download(name)),
                };
                tokio::spawn(fetch(
                    listed,
                    wanted.part,
                    address,
                    headers,
                    sender,
                    request,
                ));
                receiver
            }
        }
    };
    follow(progress, kind).await
}

/// Whether `address` is a plain MP4 file and not a part of an HLS playlist.
fn is_mp4(core: &Core, address: &str) -> bool {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    (extension.eq_ignore_ascii_case("mp4") || extension.eq_ignore_ascii_case("m4v"))
        && !core.names.in_fmp4(address)
}

/// What a `Range` header of an MP4 asks for, before the size is known.
enum Asked {
    /// Not one readable range: the whole file is answered, with 200.
    Whole,
    From(u64, Option<u64>),
    Last(u64),
}

/// One `bytes=a-b`, `bytes=a-` or `bytes=-n`. Several ranges, a reversed one
/// and anything unreadable are `Whole`.
fn parse_range(value: &HeaderValue) -> Asked {
    let spec = value
        .to_str()
        .ok()
        .and_then(|value| value.trim().strip_prefix("bytes="))
        .filter(|spec| !spec.contains(','))
        .and_then(|spec| spec.trim().split_once('-'));
    let number = |text: &str| {
        let text = text.trim();
        (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse::<u64>().ok())
            .flatten()
    };
    match spec {
        Some(("", last)) => number(last).map_or(Asked::Whole, Asked::Last),
        Some((first, "")) => number(first).map_or(Asked::Whole, |first| Asked::From(first, None)),
        Some((first, last)) => match (number(first), number(last)) {
            (Some(first), Some(last)) if first <= last => Asked::From(first, Some(last)),
            _ => Asked::Whole,
        },
        None => Asked::Whole,
    }
}

/// The bytes of a file of `size` bytes that `asked` names: `Ok(None)` is all
/// of it, `Err` is 416.
fn span(asked: &Asked, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let (first, last) = match *asked {
        Asked::Whole => return Ok(None),
        Asked::From(first, last) => (first, last.unwrap_or(u64::MAX)),
        Asked::Last(0) => return Err(()),
        Asked::Last(count) => (size.saturating_sub(count), u64::MAX),
    };
    if first >= size {
        return Err(());
    }
    Ok(Some((first, last.min(size - 1))))
}

fn unsatisfiable(size: u64) -> Response<Body> {
    let mut response = server::text(StatusCode::RANGE_NOT_SATISFIABLE, "");
    if let Ok(range) = HeaderValue::try_from(format!("bytes */{size}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// A range of an MP4: the file is downloaded whole, once, and the range is
/// cut from it; the origin never sees the range.
async fn mp4_range(
    core: Arc<Core>,
    address: String,
    whole: PathBuf,
    headers: HeaderMap,
    request: u64,
    range: HeaderValue,
    kind: &'static str,
) -> Response<Body> {
    let asked = parse_range(&range);
    if let Some((mut file, size)) = open(&whole) {
        if let Some(name) = name_of(&whole) {
            core.journal.found(name, size, None);
        }
        let hold = name_of(&whole).and_then(|name| core.journal.hold_file(name));
        let response = match span(&asked, size) {
            Err(()) => unsatisfiable(size),
            Ok(None) => from_file(file, size, kind),
            Ok(Some((first, last))) => match file.seek(SeekFrom::Start(first)) {
                Ok(_) => partial(file, first, last, size, kind),
                Err(_) => server::text(StatusCode::INTERNAL_SERVER_ERROR, "rncv-core: read failed"),
            },
        };
        return match hold {
            Some(hold) => held(response, hold),
            None => response,
        };
    }
    let fetched = Box::pin(answer(
        Arc::clone(&core),
        Method::GET,
        address,
        Some(whole),
        headers,
        request,
    ))
    .await;
    if !fetched.status().is_success() {
        return fetched;
    }
    let Ok(body) = fetched.into_body().collect().await else {
        return server::text(StatusCode::BAD_GATEWAY, "rncv-core: origin cut off");
    };
    let body = body.to_bytes();
    let size = body.len() as u64;
    let mut response = match span(&asked, size) {
        Err(()) => return unsatisfiable(size),
        Ok(None) => server::full(body),
        Ok(Some((first, last))) => {
            let mut response = server::full(body.slice(first as usize..=last as usize));
            *response.status_mut() = StatusCode::PARTIAL_CONTENT;
            if let Ok(range) = HeaderValue::try_from(format!("bytes {first}-{last}/{size}")) {
                response.headers_mut().insert(CONTENT_RANGE, range);
            }
            response
        }
    };
    server::set(&mut response, CONTENT_TYPE, kind);
    response
}

async fn fetch(
    listed: Listed,
    part: Option<Part>,
    address: String,
    headers: HeaderMap,
    progress: watch::Sender<Progress>,
    request: u64,
) {
    let answer = listed
        .core
        .origin
        .request(Method::GET, &address, headers)
        .await;
    let limit = listed.core.origin.file_limit();
    let failure = match &answer {
        Ok(answer) if answer.status().is_success() => {
            if too_large(answer, limit) {
                Some((StatusCode::BAD_GATEWAY, OriginError::TooLarge.to_string()))
            } else if is_mp4(&listed.core, &address) && is_page(answer) {
                Some((
                    StatusCode::BAD_GATEWAY,
                    "rncv-core: origin sent a page, not video".into(),
                ))
            } else {
                None
            }
        }
        Ok(answer) => Some((answer.status(), server::ORIGIN_ERROR.to_string())),
        Err(error) => Some((server::status_of(error), error.to_string())),
    };
    let mut answer = match (answer, failure) {
        (Ok(answer), None) => answer,
        (_, failure) => {
            // Unlisted first, so that a request after this one tries again.
            drop(listed);
            progress.send_modify(|p| p.head = failure.map(Err));
            return;
        }
    };
    let answered = Answered::of(&answer);
    progress.send_modify(|p| p.head = Some(Ok(answered.clone())));

    let temp = temp_path(&listed.file);
    // `None` once the disk fails: the players still get their bytes.
    let mut disk = File::create(&temp).ok();
    let mut received = 0u64;
    let ended = loop {
        match answer.chunk().await {
            Ok(Some(chunk)) => {
                received += chunk.len() as u64;
                if received > limit {
                    break false;
                }
                if disk.as_mut().is_some_and(|f| f.write_all(&chunk).is_err()) {
                    disk = None;
                }
                progress.send_modify(|p| p.chunks.push(chunk));
            }
            Ok(None) => break true,
            Err(_) => break false,
        }
    };
    let mut keep = ended && disk.is_some();
    // An empty MP4 is served and not kept.
    if received == 0 && is_mp4(&listed.core, &address) {
        keep = false;
    }
    let mut length_of_whole = None;
    match &part {
        None => keep = keep && answered.is_whole_file(received),
        Some(part) => match answered.is_part(part, received).filter(|_| keep) {
            Some(Some(total)) => {
                length_of_whole = Some(total);
                save_total(listed.file.clone(), total);
            }
            Some(None) => {
                totals().remove(&listed.file);
            }
            None => keep = false,
        },
    }
    drop(disk);
    let write = || fs::rename(&temp, &listed.file).is_ok();
    let kept = keep
        && match (&listed.writing, name_of(&listed.file)) {
            // Not written once the video was cancelled.
            (Some(writing), Some(name)) => writing.keep(name, received, length_of_whole, write),
            _ => write(),
        };
    if !kept {
        let _ = fs::remove_file(&temp);
    }
    log::write(
        if ended { "info" } else { "error" },
        "download",
        &format!(
            ",\"requestId\":{request},\"resource\":\"{}\",\"bytes\":{received},\"kept\":{kept}",
            log::resource(&address)
        ),
    );
    drop(listed);
    progress.send_modify(|p| p.end = Some(ended));
}

/// The answer of one reader of a download.
async fn follow(mut progress: watch::Receiver<Progress>, kind: &'static str) -> Response<Body> {
    let head = match progress.wait_for(|p| p.head.is_some()).await {
        Ok(p) => p.head.clone(),
        Err(_) => None,
    };
    let answered = match head {
        Some(Ok(answered)) => answered,
        Some(Err((status, message))) => return server::text(status, &message),
        None => return server::text(StatusCode::BAD_GATEWAY, server::ORIGIN_ERROR),
    };

    let (sender, body) = server::channel_body();
    // The client drops the length of an answer that comes in chunks.
    let length = answered.announced;
    tokio::spawn(async move {
        let mut next = 0;
        loop {
            let (chunk, end) = {
                let p = progress.borrow_and_update();
                (p.chunks.get(next).cloned(), p.end)
            };
            if let Some(chunk) = chunk {
                if sender.send(Ok(chunk)).await.is_err() {
                    return;
                }
                next += 1;
                continue;
            }
            match end {
                Some(true) => return,
                None if progress.changed().await.is_ok() => continue,
                // An error body ends the connection: a short transfer.
                _ => break,
            }
        }
        let _ = sender.send(Err("rncv-core: origin cut off".into())).await;
    });

    let mut response = Response::new(body);
    *response.status_mut() = answered.status;
    server::set(&mut response, CONTENT_TYPE, kind);
    if let Some(length) = length {
        response
            .headers_mut()
            .insert(CONTENT_LENGTH, HeaderValue::from(length));
    }
    if let Some(encoding) = answered.encoding {
        response.headers_mut().insert(CONTENT_ENCODING, encoding);
    }
    if let Some(range) = answered.content_range {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// A file that can be served, and its length.
fn open(path: &Path) -> Option<(File, u64)> {
    let file = File::open(path).ok()?;
    let about = file.metadata().ok().filter(|about| about.is_file())?;
    Some((file, about.len()))
}

/// The next `length` bytes of `file`.
fn from_file(file: File, length: u64, kind: &'static str) -> Response<Body> {
    let (sender, body) = server::channel_body();
    tokio::task::spawn_blocking(move || read_into(&mut file.take(length), &sender));
    let mut response = Response::new(body);
    server::set(&mut response, CONTENT_TYPE, kind);
    response
        .headers_mut()
        .insert(CONTENT_LENGTH, HeaderValue::from(length));
    response
}

fn read_into(file: &mut impl Read, sender: &mpsc::Sender<server::Chunk>) {
    let mut buffer = vec![0; READ_CHUNK];
    loop {
        let chunk = match file.read(&mut buffer) {
            Ok(0) => return,
            Ok(read) => Ok(Bytes::copy_from_slice(&buffer[..read])),
            Err(error) => Err(error.into()),
        };
        let failed = chunk.is_err();
        if sender.blocking_send(chunk).is_err() || failed {
            return;
        }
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
    let answer = match core.origin.request(method, address, headers).await {
        Ok(answer) if answer.status().is_success() => answer,
        Ok(answer) => return server::origin_error(answer.status()),
        Err(error) => return server::refused(error),
    };
    let limit = core.origin.file_limit();
    if too_large(&answer, limit) {
        return server::refused(OriginError::TooLarge);
    }
    let (head, body) = hyper::http::Response::<reqwest::Body>::from(answer).into_parts();
    let limit = usize::try_from(limit).unwrap_or(usize::MAX);
    let mut response = Response::new(Limited::new(body, limit).boxed_unsync());
    *response.status_mut() = head.status;
    for name in [
        CONTENT_LENGTH,
        CONTENT_RANGE,
        ACCEPT_RANGES,
        CONTENT_ENCODING,
    ] {
        if let Some(value) = head.headers.get(&name) {
            response.headers_mut().insert(name, value.clone());
        }
    }
    server::set(&mut response, CONTENT_TYPE, kind);
    response
}

/// Whether the origin says its answer is a web page or other text.
fn is_page(answer: &reqwest::Response) -> bool {
    let kind = answer.headers().get(CONTENT_TYPE);
    kind.and_then(|value| value.to_str().ok())
        .is_some_and(|kind| kind.trim().to_ascii_lowercase().starts_with("text/"))
}

/// Whether the origin says its answer is longer than `limit`.
fn too_large(answer: &reqwest::Response, limit: u64) -> bool {
    // The header, not the body's size hint: a HEAD answer has no body.
    let announced = answer.headers().get(CONTENT_LENGTH);
    let announced = announced.and_then(|value| value.to_str().ok()?.parse::<u64>().ok());
    announced.is_some_and(|announced| announced > limit)
}

/// The type of a file, judged by its address and, where that says nothing, by
/// the playlist that listed it: origins often say less.
fn content_type(address: &str, fmp4: bool) -> &'static str {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    match extension.to_ascii_lowercase().as_str() {
        "m4s" | "mp4" | "m4v" | "cmfv" => "video/mp4",
        "m4a" | "cmfa" => "audio/mp4",
        "aac" => "audio/aac",
        "vtt" => "text/vtt",
        "ts" => "video/mp2t",
        // A file of a playlist with an `EXT-X-MAP`.
        _ if fmp4 => "video/mp4",
        // What the JavaScript proxy says for every segment.
        _ => "video/mp2t",
    }
}

/// A name of its own for each write, beside the file it will become.
fn temp_path(file: &Path) -> PathBuf {
    static WRITES: AtomicU64 = AtomicU64::new(0);
    let mut name = file.as_os_str().to_owned();
    name.push(format!(
        ".{}{TEMP_SUFFIX}",
        WRITES.fetch_add(1, Ordering::Relaxed)
    ));
    PathBuf::from(name)
}

/// Writes a whole file in one step: readers see the old one or the new one.
pub(crate) fn store(file: &Path, body: &[u8]) -> bool {
    let temp = temp_path(file);
    let written: io::Result<()> = fs::write(&temp, body).and_then(|()| fs::rename(&temp, file));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written.is_ok()
}

/// Makes the cache folder and removes what a stopped download left in it.
pub(crate) fn prepare(folder: &Path) {
    // A folder that cannot be made only means nothing is kept.
    let _ = fs::create_dir_all(folder);
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().ends_with(TEMP_SUFFIX) {
            let _ = fs::remove_file(entry.path());
        }
    }
}
