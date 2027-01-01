//! The answers for segments and other files: the whole of a file, a part of
//! it, a download as it arrives and the origin's answer passed on.

use std::fs::File;
use std::io::Read;
use std::pin::Pin;
use std::task::{Context, Poll};

use http_body_util::{BodyExt, Limited};
use hyper::body::{Body as HttpBody, Bytes, Frame, SizeHint};
use hyper::header::{
    HeaderValue, ACCEPT_RANGES, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
};
use hyper::{Response, StatusCode};
use tokio::sync::mpsc;

use super::{channel_body, set, text, Body, BoxError, Chunk};
use crate::model::download::Reader;
use crate::model::policy::cache_name;

const READ_CHUNK: usize = 64 * 1024;

/// The answer from a file on disk: all of it, or the part that was found.
pub(crate) fn stored(
    handle: File,
    bytes: u64,
    span: Option<(u64, u64, u64)>,
    kind: &'static str,
) -> Response<Body> {
    match span {
        None => from_file(handle, bytes, kind),
        Some((from, to, total)) => partial(handle, from, to, total, kind),
    }
}

/// The 206 answer for the bytes `from` to `to`, read from where `file` stands.
pub(crate) fn partial(
    file: File,
    from: u64,
    to: u64,
    total: u64,
    kind: &'static str,
) -> Response<Body> {
    let mut response = from_file(file, to - from + 1, kind);
    part_headers(&mut response, from, to, total);
    response
}

fn part_headers(response: &mut Response<Body>, from: u64, to: u64, total: u64) {
    *response.status_mut() = StatusCode::PARTIAL_CONTENT;
    if let Ok(range) = HeaderValue::try_from(format!("bytes {from}-{to}/{total}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
}

/// 416, for a range that names nothing of a file of `size` bytes.
pub(crate) fn unsatisfiable(size: u64) -> Response<Body> {
    let mut response = text(StatusCode::RANGE_NOT_SATISFIABLE, "");
    if let Ok(range) = HeaderValue::try_from(format!("bytes */{size}")) {
        response.headers_mut().insert(CONTENT_RANGE, range);
    }
    response
}

/// The next `length` bytes of `file`.
pub(crate) fn from_file(file: File, length: u64, kind: &'static str) -> Response<Body> {
    let (sender, body) = channel_body();
    tokio::task::spawn_blocking(move || read_into(&mut file.take(length), &sender));
    let mut response = Response::new(body);
    set(&mut response, CONTENT_TYPE, kind);
    response
        .headers_mut()
        .insert(CONTENT_LENGTH, HeaderValue::from(length));
    response
}

fn read_into(file: &mut impl Read, sender: &mpsc::Sender<Chunk>) {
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

/// The same answer, which keeps `hold` until its body is dropped: read to the
/// end, or the player's connection gone.
pub(crate) fn held<H>(response: Response<Body>, hold: H) -> Response<Body>
where
    H: Send + Unpin + 'static,
{
    response.map(|body| Held { body, _hold: hold }.boxed_unsync())
}

struct Held<H> {
    body: Body,
    _hold: H,
}

impl<H: Unpin> HttpBody for Held<H> {
    type Data = Bytes;
    type Error = BoxError;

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

/// The answer of one reader of a whole download.
pub(crate) async fn follow(mut reader: Reader, kind: &'static str) -> Response<Body> {
    let answered = match reader.head().await {
        Ok(answered) => answered,
        Err((status, message)) => return text(status, &message),
    };

    // The client drops the length of an answer that comes in chunks.
    let length = answered.announced;
    let mut response = Response::new(streamed(reader, u64::MAX));
    *response.status_mut() = answered.status;
    set(&mut response, CONTENT_TYPE, kind);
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

/// The 206 answer for the bytes `first` to `last` of a download of `total`
/// bytes, sent as they arrive. The reader stands at `first`.
pub(crate) fn following(
    reader: Reader,
    first: u64,
    last: u64,
    total: u64,
    kind: &'static str,
) -> Response<Body> {
    let mut response = Response::new(streamed(reader, last + 1));
    set(&mut response, CONTENT_TYPE, kind);
    response
        .headers_mut()
        .insert(CONTENT_LENGTH, HeaderValue::from(last - first + 1));
    part_headers(&mut response, first, last, total);
    response
}

/// A body of what `reader` gives before `until`.
fn streamed(mut reader: Reader, until: u64) -> Body {
    let (sender, body) = channel_body();
    tokio::spawn(async move {
        while let Some(piece) = reader.next(until).await {
            // An error body ends the connection: a short transfer.
            let chunk = piece.map_err(|()| "rncv-core: origin cut off".into());
            let failed = chunk.is_err();
            if sender.send(chunk).await.is_err() || failed {
                return;
            }
        }
    });
    body
}

/// The origin's answer as it arrives, cut off after `limit` bytes.
pub(crate) fn relayed(answer: reqwest::Response, limit: u64, kind: &'static str) -> Response<Body> {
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
    set(&mut response, CONTENT_TYPE, kind);
    response
}

/// The type of a file, judged by its address and, where that says nothing, by
/// the playlist that listed it: origins often say less.
pub(crate) fn content_type(address: &str, fmp4: bool) -> &'static str {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    match extension.to_ascii_lowercase().as_str() {
        "m4s" | "mp4" | "m4v" | "cmfv" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "avi" => "video/x-msvideo",
        "wmv" => "video/x-ms-wmv",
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
