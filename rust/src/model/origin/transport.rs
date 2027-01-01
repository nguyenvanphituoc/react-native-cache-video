//! The port to the network: one HTTP hop, as the platform's own stack makes it.
//! A transport follows no redirect, keeps no cache and decides nothing; what an
//! origin may be asked, and with which headers, is decided before the hop.

use std::error::Error;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::BodyExt;
use hyper::body::Bytes;
use hyper::header::CONTENT_LENGTH;
use hyper::{HeaderMap, Method, StatusCode};
use url::Url;

use super::OriginError;

pub type BoxError = Box<dyn Error + Send + Sync>;

/// The body of a hop as it arrives. Dropping it cancels the hop; a body that
/// is not read holds the transfer back.
pub type HopBody = UnsyncBoxBody<Bytes, BoxError>;

/// The answer of a hop, once its status and headers are there.
pub type Pending = Pin<Box<dyn Future<Output = Result<Answer, OriginError>> + Send>>;

/// One request of one hop.
pub struct HopRequest {
    pub method: Method,
    /// An `http` or `https` address without credentials or fragment.
    pub url: Url,
    pub headers: HeaderMap,
    /// The app named this host: it may be reached on a private address.
    pub allow_private: bool,
}

pub trait Transport: Send + Sync + 'static {
    /// Starts the hop. Dropping the future cancels it.
    fn send(&self, request: HopRequest) -> Pending;

    /// What a request is given that names no `User-Agent`; `None` leaves the
    /// platform to say its own.
    fn default_agent(&self) -> Option<&'static str> {
        None
    }
}

/// Whether the end of a body can be trusted without a length: the connection
/// closing early is told apart from the end. Some transports know only at the
/// end.
#[derive(Clone, Default)]
pub struct Delimited(Arc<AtomicBool>);

impl Delimited {
    pub fn set(&self) {
        self.0.store(true, Ordering::Release);
    }

    pub fn get(&self) -> bool {
        self.0.load(Ordering::Acquire)
    }
}

/// What an origin answered: the head, and the body still to come.
pub struct Answer {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: HopBody,
    pub delimited: Delimited,
    /// The address the answer came from, when redirects led there.
    pub moved: Option<String>,
}

impl Answer {
    /// The next bytes of the body, `None` at its end.
    pub async fn chunk(&mut self) -> Result<Option<Bytes>, BoxError> {
        while let Some(frame) = self.body.frame().await {
            if let Ok(data) = frame?.into_data() {
                return Ok(Some(data));
            }
        }
        Ok(None)
    }

    /// The length the origin announced.
    pub fn content_length(&self) -> Option<u64> {
        self.headers
            .get(CONTENT_LENGTH)?
            .to_str()
            .ok()?
            .parse()
            .ok()
    }
}
