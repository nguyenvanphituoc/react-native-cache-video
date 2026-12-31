//! The loopback server. A request names its origin address in the
//! `__hls_origin_url` parameter, the same form the JavaScript proxy uses.
//! Playlists go to `playlist`, everything else to `media`.
//!
//! A guarded server also makes a secret at each start and refuses a request
//! whose `__rncv_secret` parameter is not it, so that another app on the device
//! cannot use the server. The secret is never logged.

use std::time::Duration;

mod accept;
mod head_limit;
mod lifecycle;
pub(super) mod media;
pub(super) mod playlist;
mod request;

pub use lifecycle::Server;

const MAX_CONNECTIONS: usize = 64;
const HEAD_TIMEOUT: Duration = Duration::from_secs(15);
/// A longer request head closes the connection.
const MAX_HEAD: usize = 32 * 1024;
/// How long a stopping server lets answers be written before it cuts them.
const STOP_GRACE: Duration = Duration::from_millis(250);
