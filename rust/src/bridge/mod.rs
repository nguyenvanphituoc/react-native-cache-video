//! What the C and JNI bridges call: each function answers in the shape they
//! return and never unwinds into the caller.

mod eviction;
mod indexing;
mod prefetching;
mod serving;

pub(crate) use eviction::{eviction_protect, eviction_reply, eviction_start, eviction_stop};
pub(crate) use indexing::{
    index_clear, index_dump, index_mark, index_register, index_release, index_remove,
    index_set_limit, index_start, index_status, index_stop,
};
pub(crate) use prefetching::{
    explain_key, key_rules_set, log_configure, origin_headers_set, prefetch_app_state,
    prefetch_configure, prefetch_start, prefetch_status,
};
pub(crate) use serving::{cancel, poll, save_totals, secret, serve, start, stop};
