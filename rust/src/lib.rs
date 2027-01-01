//! The shared native core: a loopback server that caches HLS for the player, the
//! cache and the download logic, and the entry points the iOS and Android
//! modules call. It asks no origin itself: each request is made by the app's own
//! network stack, through the transport of `model::origin`. It carries no React
//! Native type.
//!
//! Four layers, and dependencies point one way, `ffi` -> `controller` ->
//! `view` -> `model` (checked by `scripts/lint/rust-mvc.mjs`):
//!
//! - `model`: what is cached, how it is fetched and kept, and the rules.
//! - `view`: the answers made of it.
//! - `controller`: the player's requests and the app's calls.
//! - `ffi`: the C and JNI entry points, and what only they can reach.

mod controller;
mod ffi;
mod model;
mod view;

// The public paths of the crate, as the tests and the entry points name them.
#[cfg(not(target_os = "android"))]
pub use ffi::ios;
pub use model::download::save_total;
pub use model::log_ring as log;
pub use model::policy::{cache_name, keyrules, originheaders};
pub use model::registry::Journal;
pub use model::{index, origin, prefetch};

pub mod playlist {
    pub use crate::view::http::playlist::rewrite;
}

pub mod server {
    pub use crate::controller::http::Server;
    pub use crate::model::Cache;
}

// The calls the entry points make.
pub(crate) use controller::bridge::*;

/// What the C and JNI bridges return instead of a port.
pub const INVALID_ARGUMENT: i32 = -1;
pub const NO_SERVER: i32 = -2;
