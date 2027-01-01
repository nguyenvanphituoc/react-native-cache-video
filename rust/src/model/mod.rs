//! The model: what is cached, how it is fetched and kept, and the rules that
//! decide both. It knows no answer, no request handler and no foreign
//! interface.

use std::path::PathBuf;
use std::sync::Arc;

pub mod claims;
pub mod download;
pub mod index;
pub mod log_ring;
pub(crate) mod naming;
pub mod origin;
pub mod playlist;
pub mod policy;
pub mod prefetch;
pub mod registry;

/// The query parameter of a proxy address that names the origin address.
pub(crate) const ORIGIN_PARAMETER: &str = "__hls_origin_url";
/// The query parameter that carries the secret of a guarded server.
pub(crate) const SECRET_PARAMETER: &str = "__rncv_secret";

/// Where and how files are kept.
#[derive(Clone)]
pub struct Cache {
    pub folder: PathBuf,
    /// Query parameters that are not part of a cache key.
    pub denylist: Vec<String>,
}

impl Cache {
    /// The query parameters that are not part of a key: the app's signing
    /// parameters when it set them, else the server's own list.
    pub(crate) fn denylist(&self) -> Arc<[String]> {
        policy::signing_params().unwrap_or_else(|| self.denylist.as_slice().into())
    }
}

/// What every request of one server shares.
pub(crate) struct Core {
    pub origin: origin::Origin,
    /// Without it nothing is read from or written to disk.
    pub cache: Option<Cache>,
    pub port: u16,
    /// What every request must carry, when the server is guarded.
    pub secret: Option<String>,
    pub flights: download::Flights,
    pub names: playlist::Names,
    pub journal: Arc<registry::Journal>,
    pub prefetch: prefetch::Prefetch,
    /// The downloads players wait for.
    pub players: prefetch::Players,
}
