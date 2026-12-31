//! Segments and other files: served from disk, else downloaded once into a
//! temporary file that every waiting player reads from as it grows, so memory
//! does not grow with the file. Only a complete file of a successful answer is
//! kept, or, under its own name, the complete part that a `bytes=a-b` range
//! asked for. A download a player asked for goes on when the player leaves; one
//! that only prefetch asked for stops with it. An answer longer than the origin
//! client's limit is refused, or cut when it did not say its length.

mod answered;
mod disk;
mod fetch;
mod range;
mod serve;
mod totals;

pub(crate) use answered::{too_large, Answered};
pub(crate) use disk::{name_of, prepare, store, Found, Wanted};
pub(crate) use fetch::{fetch, Flights, Listed};
pub(crate) use range::{is_mp4, parse_range, span, Asked};
pub(crate) use serve::{Download, Reader, Unended};
pub(crate) use totals::forget_total;
pub use totals::save_total;

/// What a player is told where the origin's page would be.
pub(crate) const ORIGIN_ERROR: &str = "rncv-core: origin answered with an error";
/// Leftovers of a stopped download. Never the JavaScript proxy's `.part`.
const TEMP_SUFFIX: &str = ".core.part";
