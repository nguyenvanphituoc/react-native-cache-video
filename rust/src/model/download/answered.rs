//! What the origin said before the body.

use hyper::header::{
    HeaderName, HeaderValue, CONTENT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE,
    TRANSFER_ENCODING,
};
use hyper::StatusCode;

use crate::model::origin::Unpacked;
use crate::model::policy::cache_name::Part;

/// What the origin said before the body.
#[derive(Clone)]
pub(crate) struct Answered {
    pub status: StatusCode,
    pub content_type: Option<HeaderValue>,
    pub content_range: Option<HeaderValue>,
    pub encoding: Option<HeaderValue>,
    pub announced: Option<u64>,
    /// The body says itself where it ends: in chunks, or compressed.
    pub(super) delimited: bool,
}

/// Whether the origin says its answer is a web page or other text.
pub(super) fn is_page(answer: &reqwest::Response) -> bool {
    let kind = answer.headers().get(CONTENT_TYPE);
    kind.and_then(|value| value.to_str().ok())
        .is_some_and(|kind| kind.trim().to_ascii_lowercase().starts_with("text/"))
}

/// Whether the origin says its answer is longer than `limit`.
pub(crate) fn too_large(answer: &reqwest::Response, limit: u64) -> bool {
    // The header, not the body's size hint: a HEAD answer has no body.
    let announced = answer.headers().get(CONTENT_LENGTH);
    let announced = announced.and_then(|value| value.to_str().ok()?.parse::<u64>().ok());
    announced.is_some_and(|announced| announced > limit)
}

impl Answered {
    pub fn of(answer: &reqwest::Response) -> Self {
        let headers = answer.headers();
        let text = |name: HeaderName| headers.get(name).and_then(|value| value.to_str().ok());
        Self {
            status: answer.status(),
            content_type: headers.get(CONTENT_TYPE).cloned(),
            content_range: headers.get(CONTENT_RANGE).cloned(),
            encoding: headers
                .get(CONTENT_ENCODING)
                .filter(|value| value.as_bytes() != b"identity")
                .cloned(),
            announced: text(CONTENT_LENGTH).and_then(|value| value.parse().ok()),
            delimited: answer.extensions().get::<Unpacked>().is_some()
                || text(TRANSFER_ENCODING)
                    .is_some_and(|value| value.to_ascii_lowercase().contains("chunked")),
        }
    }

    /// Whether nothing tells a whole body from one that was cut: it ends where
    /// the connection closes.
    pub fn ends_when_closed(&self) -> bool {
        self.announced.is_none() && !self.delimited
    }

    /// Whether a body that ended after `received` bytes is the whole file.
    /// With neither a length nor chunks, a cut connection looks like the end.
    pub fn is_whole_file(&self, received: u64) -> bool {
        self.status == StatusCode::OK
            && self.encoding.is_none()
            && match self.announced {
                Some(announced) => announced == received,
                None => self.delimited,
            }
    }

    /// Whether a body that ended after `received` bytes is all of `part`; if
    /// so, the length of the whole resource, when the origin told it.
    pub(super) fn is_part(&self, part: &Part, received: u64) -> Option<Option<u64>> {
        if self.status != StatusCode::PARTIAL_CONTENT || self.encoding.is_some() {
            return None;
        }
        let range = self.content_range.as_ref()?.to_str().ok()?;
        let (span, total) = range.strip_prefix("bytes ")?.split_once('/')?;
        let (first, last) = span.split_once('-')?;
        let (first, last) = (first.parse::<u64>().ok()?, last.parse::<u64>().ok()?);
        let total = total.parse::<u64>().ok();
        // A range that runs past the end is answered up to the end.
        let asked =
            first == part.from && (last == part.to || (last < part.to && total == Some(last + 1)));
        let complete = asked && last >= first && received.checked_sub(1) == Some(last - first);
        complete.then_some(total)
    }
}
