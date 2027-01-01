//! A body that an origin compressed although it was asked not to: it is
//! unpacked here, so that the player, the cache and a playlist get the file
//! itself. The longest answer of the client bounds what comes out of it.

use std::io::Write;
use std::pin::Pin;
use std::task::{ready, Context, Poll};

use flate2::write::MultiGzDecoder;
use flate2::{Decompress, FlushDecompress, Status};
use hyper::body::{Body as HttpBody, Bytes, Frame};
use hyper::http::response::Builder;
use reqwest::header::{CONTENT_ENCODING, CONTENT_LENGTH};
use reqwest::{Body, Method, Response, StatusCode};

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// How much of the compressed body is unpacked at a time: it bounds what one
/// piece can grow to, at some thousand times its size.
const STEP: usize = 4 * 1024;
const PIECE: usize = 32 * 1024;

/// Marks an answer whose body was unpacked: it ends in an error unless the
/// compressed stream came to its own end, so its end can be trusted.
#[derive(Clone, Copy)]
pub(crate) struct Unpacked;

enum Unpacker {
    Gzip(Box<MultiGzDecoder<Vec<u8>>>),
    /// `deflate` in HTTP is a zlib stream.
    Zlib(Box<Decompress>, bool),
}

impl Unpacker {
    /// The one for `encoding`, when `start` opens such a stream: a body that
    /// only says it is compressed is left as it is.
    fn of(encoding: &str, start: &[u8]) -> Option<Self> {
        match (encoding, start) {
            ("gzip" | "x-gzip", [0x1f, 0x8b, ..]) => {
                Some(Self::Gzip(Box::new(MultiGzDecoder::new(Vec::new()))))
            }
            ("deflate", [first, second, ..])
                if first & 0x0f == 8
                    && (u16::from(*first) * 256 + u16::from(*second)) % 31 == 0 =>
            {
                Some(Self::Zlib(Box::new(Decompress::new(true)), false))
            }
            _ => None,
        }
    }

    fn push(&mut self, mut packed: &[u8]) -> Result<Vec<u8>, BoxError> {
        match self {
            Self::Gzip(decoder) => {
                decoder.write_all(packed)?;
                decoder.flush()?;
                Ok(std::mem::take(decoder.get_mut()))
            }
            Self::Zlib(decoder, ended) => {
                let mut out = Vec::new();
                while !*ended {
                    out.reserve(PIECE);
                    let (read, written) = (decoder.total_in(), out.len());
                    let status = decoder.decompress_vec(packed, &mut out, FlushDecompress::None)?;
                    packed = &packed[(decoder.total_in() - read) as usize..];
                    *ended = status == Status::StreamEnd;
                    // Nothing left to read and no more to give.
                    if packed.is_empty() && out.len() < out.capacity() && out.len() >= written {
                        break;
                    }
                }
                Ok(out)
            }
        }
    }

    /// What is left, or an error when the stream was cut short.
    fn finish(&mut self) -> Result<Vec<u8>, BoxError> {
        match self {
            Self::Gzip(decoder) => {
                decoder.try_finish()?;
                Ok(std::mem::take(decoder.get_mut()))
            }
            Self::Zlib(_, true) => Ok(Vec::new()),
            Self::Zlib(..) => Err("rncv-core: compressed body cut short".into()),
        }
    }
}

/// The body of an answer, with the bytes already read of it in front.
struct Decoding {
    source: Body,
    pending: Bytes,
    failed: Option<BoxError>,
    unpacker: Option<Unpacker>,
    /// Bytes that may still come out.
    room: u64,
    done: bool,
}

impl Decoding {
    fn counted(&mut self, out: Vec<u8>) -> Result<Bytes, BoxError> {
        let Some(room) = self.room.checked_sub(out.len() as u64) else {
            return Err("rncv-core: origin answer too large".into());
        };
        self.room = room;
        Ok(out.into())
    }
}

impl HttpBody for Decoding {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        let this = &mut *self;
        loop {
            if this.done {
                return Poll::Ready(None);
            }
            let out = if !this.pending.is_empty() {
                match &mut this.unpacker {
                    None => {
                        return Poll::Ready(Some(Ok(Frame::data(std::mem::take(
                            &mut this.pending,
                        )))))
                    }
                    Some(unpacker) => {
                        let step = this.pending.split_to(this.pending.len().min(STEP));
                        unpacker.push(&step).and_then(|out| this.counted(out))
                    }
                }
            } else if let Some(error) = this.failed.take() {
                Err(error)
            } else {
                match ready!(Pin::new(&mut this.source).poll_frame(context)) {
                    Some(Ok(frame)) => {
                        this.pending = frame.into_data().unwrap_or_default();
                        continue;
                    }
                    Some(Err(error)) => Err(error.into()),
                    None => {
                        this.done = true;
                        match this.unpacker.take() {
                            None => continue,
                            Some(mut unpacker) => {
                                unpacker.finish().and_then(|out| this.counted(out))
                            }
                        }
                    }
                }
            };
            match out {
                Ok(out) if out.is_empty() => continue,
                Ok(out) => return Poll::Ready(Some(Ok(Frame::data(out)))),
                Err(error) => {
                    this.done = true;
                    return Poll::Ready(Some(Err(error)));
                }
            }
        }
    }
}

/// `answer` with its body unpacked, when it is a compressed 200 answer; any
/// other one as it is. At most `limit` bytes come out.
pub(super) async fn unpacked(method: &Method, mut answer: Response, limit: u64) -> Response {
    let encoding = answer
        .headers()
        .get(CONTENT_ENCODING)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim().to_ascii_lowercase());
    let Some(encoding) = encoding.filter(|encoding| {
        answer.status() == StatusCode::OK
            && matches!(encoding.as_str(), "gzip" | "x-gzip" | "deflate")
    }) else {
        return answer;
    };
    if method == Method::HEAD {
        // The length is that of the compressed body, which is never served.
        answer.headers_mut().remove(CONTENT_ENCODING);
        answer.headers_mut().remove(CONTENT_LENGTH);
        return answer;
    }
    let mut start = Vec::new();
    let mut failed = None;
    while start.len() < 2 {
        match answer.chunk().await {
            Ok(Some(chunk)) => start.extend_from_slice(&chunk),
            Ok(None) => break,
            Err(error) => {
                failed = Some(error.into());
                break;
            }
        }
    }
    let unpacker = Unpacker::of(&encoding, &start);
    // The client's answer, put together again around the unpacked body.
    let mut again = Builder::new()
        .status(answer.status())
        .version(answer.version());
    if let Some(headers) = again.headers_mut() {
        *headers = std::mem::take(answer.headers_mut());
        if unpacker.is_some() {
            headers.remove(CONTENT_ENCODING);
            headers.remove(CONTENT_LENGTH);
        }
    }
    if unpacker.is_some() {
        again = again.extension(Unpacked);
    }
    let body = Decoding {
        source: answer.into(),
        pending: start.into(),
        failed,
        unpacker,
        room: limit,
        done: false,
    };
    again
        .body(Body::wrap(body))
        .expect("the status, version and headers of an answer make one")
        .into()
}
