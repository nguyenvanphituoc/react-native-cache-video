//! Segments and other files: served from disk, else downloaded once and passed
//! to every waiting player as the bytes arrive. Only a complete file of a
//! successful answer is kept, or, under its own name, the complete part that a
//! `bytes=a-b` range asked for. A download goes on when its player leaves. An
//! answer longer than the origin client's limit is refused, or cut when it did
//! not say its length.

mod answered;
mod disk;
mod fetch;
mod range;
mod totals;

pub(crate) use answered::{too_large, Answered};
pub(crate) use disk::{name_of, open, prepare, store, Found, Wanted};
pub(crate) use fetch::{fetch, Flights, Listed, Progress};
pub(crate) use range::{is_mp4, parse_range, span};
pub(crate) use totals::forget_total;
pub use totals::save_total;

/// What a player is told where the origin's page would be.
pub(crate) const ORIGIN_ERROR: &str = "rncv-core: origin answered with an error";
/// Leftovers of a stopped download. Never the JavaScript proxy's `.part`.
const TEMP_SUFFIX: &str = ".core.part";
