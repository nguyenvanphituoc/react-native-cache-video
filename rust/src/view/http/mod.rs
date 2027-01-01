//! The answers to a player: what the core says itself, a body fed through a
//! channel, a file or a download, and a playlist.

use std::error::Error;
use std::pin::Pin;
use std::task::{Context, Poll};

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body as HttpBody, Bytes, Frame};
use hyper::header::{HeaderName, HeaderValue};
use hyper::{Response, StatusCode};
use tokio::sync::mpsc;

use crate::model::download::ORIGIN_ERROR;
use crate::model::origin::OriginError;

pub mod media;
pub mod playlist;

pub(crate) type BoxError = Box<dyn Error + Send + Sync>;
pub(crate) type Body = UnsyncBoxBody<Bytes, BoxError>;
pub(crate) type Chunk = Result<Bytes, BoxError>;

pub(crate) fn refused(error: OriginError) -> Response<Body> {
    text(error.status(), &error.to_string())
}

/// The origin's own error status, without its page.
pub(crate) fn origin_error(status: StatusCode) -> Response<Body> {
    text(status, ORIGIN_ERROR)
}

pub(crate) fn text(status: StatusCode, message: &str) -> Response<Body> {
    let mut response = full(Bytes::copy_from_slice(message.as_bytes()));
    *response.status_mut() = status;
    response
}

pub(crate) fn full(body: Bytes) -> Response<Body> {
    Response::new(
        Full::new(body)
            .map_err(|never| match never {})
            .boxed_unsync(),
    )
}

pub(crate) fn set(response: &mut Response<Body>, name: HeaderName, value: &'static str) {
    response
        .headers_mut()
        .insert(name, HeaderValue::from_static(value));
}

/// A body fed through a channel; an error sent into it cuts the transfer.
pub(crate) fn channel_body() -> (mpsc::Sender<Chunk>, Body) {
    let (sender, receiver) = mpsc::channel(1);
    (sender, Channel(receiver).boxed_unsync())
}

struct Channel(mpsc::Receiver<Chunk>);

impl HttpBody for Channel {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        self.0
            .poll_recv(context)
            .map(|next| next.map(|chunk| chunk.map(Frame::data)))
    }
}
