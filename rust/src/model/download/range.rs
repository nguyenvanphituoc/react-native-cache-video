//! The ranges of a video of one file: which addresses have them cut from it,
//! and which bytes a `Range` header names.

use hyper::header::HeaderValue;

use crate::model::policy::{self, cache_name};
use crate::model::Core;

/// Whether `address` is a video of one file, as an MP4, and not a part of an
/// HLS playlist.
pub(crate) fn is_mp4(core: &Core, address: &str) -> bool {
    let path = cache_name::parse(address).map(|url| url.path);
    let extension = cache_name::extension(path.as_deref().unwrap_or(""));
    policy::FILES
        .iter()
        .any(|kind| extension.eq_ignore_ascii_case(kind))
        && !core.names.in_fmp4(address)
}

/// What a `Range` header of an MP4 asks for, before the size is known.
pub(crate) enum Asked {
    /// Not one readable range: the whole file is answered, with 200.
    Whole,
    From(u64, Option<u64>),
    Last(u64),
}

/// One `bytes=a-b`, `bytes=a-` or `bytes=-n`. Several ranges, a reversed one
/// and anything unreadable are `Whole`.
pub(crate) fn parse_range(value: &HeaderValue) -> Asked {
    let spec = value
        .to_str()
        .ok()
        .and_then(|value| value.trim().strip_prefix("bytes="))
        .filter(|spec| !spec.contains(','))
        .and_then(|spec| spec.trim().split_once('-'));
    let number = |text: &str| {
        let text = text.trim();
        (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()))
            .then(|| text.parse::<u64>().ok())
            .flatten()
    };
    match spec {
        Some(("", last)) => number(last).map_or(Asked::Whole, Asked::Last),
        Some((first, "")) => number(first).map_or(Asked::Whole, |first| Asked::From(first, None)),
        Some((first, last)) => match (number(first), number(last)) {
            (Some(first), Some(last)) if first <= last => Asked::From(first, Some(last)),
            _ => Asked::Whole,
        },
        None => Asked::Whole,
    }
}

/// The bytes of a file of `size` bytes that `asked` names: `Ok(None)` is all
/// of it, `Err` is 416.
pub(crate) fn span(asked: &Asked, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let (first, last) = match *asked {
        Asked::Whole => return Ok(None),
        Asked::From(first, last) => (first, last.unwrap_or(u64::MAX)),
        Asked::Last(0) => return Err(()),
        Asked::Last(count) => (size.saturating_sub(count), u64::MAX),
    };
    if first >= size {
        return Err(());
    }
    Ok(Some((first, last.min(size - 1))))
}
