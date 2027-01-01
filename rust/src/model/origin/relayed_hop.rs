//! The reading end of one relayed hop: its answer, then its body at the pace it
//! is read. Dropping it stops the hop.

use std::future::{poll_fn, Future};
use std::pin::Pin;
use std::task::{Context, Poll};

use http_body_util::BodyExt;
use hyper::body::{Body, Bytes, Frame};
use tokio::time::{sleep, timeout, Sleep};

use super::relay::{lock, Relay, Shared, RESUME_AT};
use super::transport::{Answer, BoxError};
use super::OriginError;

pub(super) struct RelayedHop {
    relay: Relay,
    id: u64,
    hop: Shared,
    /// Runs while bytes are waited for.
    silent: Option<Pin<Box<Sleep>>>,
    done: bool,
}

impl RelayedHop {
    pub(super) fn new(relay: Relay, id: u64, hop: Shared) -> Self {
        Self {
            relay,
            id,
            hop,
            silent: None,
            done: false,
        }
    }

    pub(super) async fn answer(self) -> Result<Answer, OriginError> {
        let head = poll_fn(|context| {
            let mut hop = lock(&self.hop);
            if let Some((status, headers)) = hop.head.take() {
                // Kept in place, so that a second answer is ignored.
                hop.head = Some((status, Default::default()));
                return Poll::Ready(Ok((status, headers, hop.delimited.clone())));
            }
            if let Some(Err(error)) = &hop.end {
                return Poll::Ready(Err(*error));
            }
            hop.waker = Some(context.waker().clone());
            Poll::Pending
        });
        let (status, headers, delimited) = timeout(self.relay.silence(), head)
            .await
            .map_err(|_| OriginError::Unreachable)??;
        Ok(Answer {
            status,
            headers,
            body: self.boxed_unsync(),
            delimited,
            moved: None,
        })
    }
}

impl Body for RelayedHop {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        let this = &mut *self;
        if this.done {
            return Poll::Ready(None);
        }
        let mut hop = lock(&this.hop);
        if let Some(chunk) = hop.chunks.pop_front() {
            hop.buffered -= chunk.len();
            let resume = hop.paused && hop.buffered <= RESUME_AT;
            hop.paused &= !resume;
            drop(hop);
            this.silent = None;
            if let (true, Some(platform)) = (resume, this.relay.platform()) {
                platform.resume(this.id);
            }
            return Poll::Ready(Some(Ok(Frame::data(chunk))));
        }
        if let Some(end) = hop.end {
            drop(hop);
            this.done = true;
            return Poll::Ready(end.err().map(|error| Err(error.into())));
        }
        hop.waker = Some(context.waker().clone());
        drop(hop);
        let silence = this.relay.silence();
        let silent = this.silent.get_or_insert_with(|| Box::pin(sleep(silence)));
        if silent.as_mut().poll(context).is_pending() {
            return Poll::Pending;
        }
        this.done = true;
        this.relay.forget(this.id);
        Poll::Ready(Some(Err("rncv-core: origin silent".into())))
    }
}

impl Drop for RelayedHop {
    fn drop(&mut self) {
        self.relay.forget(self.id);
    }
}
