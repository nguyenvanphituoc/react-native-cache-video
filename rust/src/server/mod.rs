//! The loopback server. A request names its origin address in the
//! `__hls_origin_url` parameter, the same form the JavaScript proxy uses.
//! Playlists go to `playlist`, everything else to `download`.
//!
//! A guarded server also makes a secret at each start and refuses a request
//! whose `__rncv_secret` parameter is not it, so that another app on the device
//! cannot use the server. The secret is never logged.

use std::error::Error;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::combinators::UnsyncBoxBody;
use hyper::body::Bytes;

use crate::download::Flights;
use crate::origin::Origin;
use crate::playlist;
use crate::prefetch::Prefetch;
use crate::registry::Journal;

mod accept;
mod head_limit;
mod lifecycle;
mod reply;
mod request;

pub use lifecycle::Server;
pub(crate) use reply::{channel_body, full, origin_error, refused, set, status_of, text};

pub(crate) const ORIGIN_PARAMETER: &str = "__hls_origin_url";
pub(crate) const SECRET_PARAMETER: &str = "__rncv_secret";
pub(crate) const ORIGIN_ERROR: &str = "rncv-core: origin answered with an error";
const MAX_CONNECTIONS: usize = 64;
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);
/// A longer request head closes the connection.
const MAX_HEAD: usize = 32 * 1024;
/// How long a stopping server lets answers be written before it cuts them.
const STOP_GRACE: Duration = Duration::from_millis(250);

pub(crate) type BoxError = Box<dyn Error + Send + Sync>;
pub(crate) type Body = UnsyncBoxBody<Bytes, BoxError>;
pub(crate) type Chunk = Result<Bytes, BoxError>;

/// Where and how files are kept.
pub struct Cache {
    pub folder: PathBuf,
    /// Query parameters that are not part of a cache key.
    pub denylist: Vec<String>,
}

/// What every request of one server shares.
pub(crate) struct Core {
    pub origin: Origin,
    /// Without it nothing is read from or written to disk.
    pub cache: Option<Cache>,
    pub port: u16,
    /// What every request must carry, when the server is guarded.
    pub secret: Option<String>,
    pub flights: Flights,
    pub names: playlist::Names,
    pub journal: Arc<Journal>,
    pub prefetch: Prefetch,
}
