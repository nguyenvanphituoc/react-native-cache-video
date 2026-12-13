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
mod serve;
mod totals;

pub(crate) use answered::Answered;
pub(crate) use disk::{name_of, prepare, store};
pub(crate) use fetch::Flights;
pub(crate) use serve::answer;
pub(crate) use totals::forget_total;
pub use totals::save_total;

const READ_CHUNK: usize = 64 * 1024;
/// Leftovers of a stopped download. Never the JavaScript proxy's `.part`.
const TEMP_SUFFIX: &str = ".core.part";
