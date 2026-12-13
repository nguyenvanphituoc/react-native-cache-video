//! The shared native core: a loopback server that caches HLS for the player,
//! whose origin requests are checked by the platform certificate verifier, and
//! the entry points the iOS and Android modules call. It carries no React
//! Native type.

pub mod cache_name;
mod download;
pub use download::save_total;
mod hop;
pub mod index;
pub mod keyrules;
pub mod log;
pub mod origin;
pub mod originheaders;
pub mod playlist;
pub mod prefetch;
mod registry;
pub use registry::Journal;
mod bridge;
mod revocation;
pub mod server;

#[cfg(target_os = "android")]
mod android;
#[cfg(not(target_os = "android"))]
pub mod ios;

pub(crate) use bridge::*;

/// What the C and JNI bridges return instead of a port.
pub const INVALID_ARGUMENT: i32 = -1;
pub const NO_SERVER: i32 = -2;
