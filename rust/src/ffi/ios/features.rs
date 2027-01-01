//! C entry points of the calls made by a video's address: lookup, removal,
//! prefetch and the settings that shape keys and reach origins. Each answers in
//! JSON; a null or non-UTF-8 argument is answered `bad-argument`.

use std::ffi::c_char;

use super::{given, text, use_platform_log};
use crate::view::dto::error;

/// `call` over the text behind `pointer`, else the refusal.
///
/// # Safety
/// `pointer` is null or a NUL-terminated string that outlives the call.
unsafe fn with_text(pointer: *const c_char, call: impl FnOnce(&str) -> String) -> *mut c_char {
    given(Some(text(pointer).map_or_else(error::bad_argument, call)))
}

/// Whether the video at `address` is cached: `{"code":0,"key":…,"cached":bool}`,
/// with `path` and `bytes` when it is.
///
/// # Safety
/// `address` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_lookup(address: *const c_char) -> *mut c_char {
    use_platform_log();
    with_text(address, crate::lookup)
}

/// Stops the work for the video at `address` and deletes its files:
/// `{"code":0,"key":…,"removed":[names]}`.
///
/// # Safety
/// `address` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_remove_url(address: *const c_char) -> *mut c_char {
    use_platform_log();
    with_text(address, crate::remove_url)
}

/// Takes the first `window` of `addresses` (a JSON array of strings) as the
/// window of videos to download: `{"code":0,"accepted":N}`.
///
/// # Safety
/// `addresses` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_prefetch_window(addresses: *const c_char) -> *mut c_char {
    with_text(addresses, crate::prefetch_start)
}

/// Downloads `addresses` (a JSON array of strings) too, the window unchanged.
///
/// # Safety
/// `addresses` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_prefetch_add(addresses: *const c_char) -> *mut c_char {
    with_text(addresses, crate::prefetch_add)
}

/// Sets the segments fetched of each video: the text of a whole number from 0.
///
/// # Safety
/// `count` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_prefetch_segment_count(count: *const c_char) -> *mut c_char {
    with_text(count, crate::prefetch_segment_count)
}

/// Sets the query parameters (a JSON array of names) left out of every cache
/// key; an empty array gives the default ones.
///
/// # Safety
/// `params` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_signing_params(params: *const c_char) -> *mut c_char {
    use_platform_log();
    with_text(params, crate::signing_params_set)
}

/// Sets the hosts (a JSON array) that may be asked even on a private address.
///
/// # Safety
/// `hosts` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_allow_private_hosts(hosts: *const c_char) -> *mut c_char {
    use_platform_log();
    with_text(hosts, crate::private_hosts_set)
}
