//! What the C and JNI entry points call: each function answers in the shape
//! they return and never unwinds into the caller.

mod cache;
mod eviction;
mod indexing;
mod policy;
mod prefetch;
mod server;

pub(crate) use cache::{lookup, remove_url};
pub(crate) use eviction::{eviction_protect, eviction_reply, eviction_start, eviction_stop};
pub(crate) use indexing::{
    index_clear, index_dump, index_mark, index_register, index_release, index_remove,
    index_set_limit, index_start, index_status, index_stop,
};
pub(crate) use policy::{
    explain_key, key_rules_set, log_configure, origin_headers_set, private_hosts_set,
    signing_params_set,
};
pub(crate) use prefetch::{
    prefetch_add, prefetch_app_state, prefetch_configure, prefetch_segment_count, prefetch_start,
    prefetch_status, warm,
};
pub(crate) use server::{cancel, poll, save_totals, secret, serve, start, stop};
