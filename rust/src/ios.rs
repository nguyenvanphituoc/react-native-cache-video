//! C entry points, declared in `include/rncv_core.h`, and the Apple side of
//! the parameter order.

use std::ffi::{c_char, CStr, CString};

/// Starts a server that keeps nothing and answers only requests that carry
/// `rncv_core_secret`. Returns its port, or a negative code.
#[no_mangle]
pub extern "C" fn rncv_core_start(port: i32) -> i32 {
    crate::start(port)
}

/// Starts a caching server that asks for no secret, for checks on the
/// development machine. Returns its port, or a negative code.
///
/// # Safety
/// Each pointer is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_serve(
    port: i32,
    cache_folder: *const c_char,
    denylist: *const c_char,
) -> i32 {
    serve(port, cache_folder, denylist, false)
}

/// Starts the app's caching server, which answers only requests that carry
/// `rncv_core_secret`. Returns its port, or a negative code.
///
/// # Safety
/// As `rncv_core_serve`.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_serve_guarded(
    port: i32,
    cache_folder: *const c_char,
    denylist: *const c_char,
) -> i32 {
    serve(port, cache_folder, denylist, true)
}

/// # Safety
/// As `rncv_core_serve`.
unsafe fn serve(
    port: i32,
    cache_folder: *const c_char,
    denylist: *const c_char,
    guarded: bool,
) -> i32 {
    match (text(cache_folder), text(denylist)) {
        (Some(folder), Some(denylist)) => crate::serve(port, folder, denylist, guarded),
        _ => crate::INVALID_ARGUMENT,
    }
}

/// The secret of the running guarded server; null when none runs.
#[no_mangle]
pub extern "C" fn rncv_core_secret() -> *mut c_char {
    given(crate::secret())
}

#[no_mangle]
pub extern "C" fn rncv_core_stop() {
    crate::stop();
}

/// The string behind `pointer`, if it is one.
///
/// # Safety
/// `pointer` is null or a NUL-terminated string that outlives the result.
unsafe fn text<'a>(pointer: *const c_char) -> Option<&'a str> {
    if pointer.is_null() {
        return None;
    }
    CStr::from_ptr(pointer).to_str().ok()
}

/// A string for the caller, who frees it with `rncv_core_free`.
fn given(text: Option<String>) -> *mut c_char {
    text.and_then(|text| CString::new(text).ok())
        .map_or(std::ptr::null_mut(), CString::into_raw)
}

/// The reports since the last call, as JSON; null on a fault.
#[no_mangle]
pub extern "C" fn rncv_core_poll() -> *mut c_char {
    given(crate::poll())
}

/// Cancels the writes for a video and returns the files named for it, as a
/// JSON array; null for a bad value.
///
/// # Safety
/// `playlist` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_cancel(playlist: *const c_char, listed: i32) -> *mut c_char {
    given(text(playlist).and_then(|playlist| crate::cancel(playlist, listed != 0)))
}

/// Hands the core the totals of parts kept earlier.
///
/// # Safety
/// Each pointer is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_save_totals(cache_folder: *const c_char, totals: *const c_char) {
    if let (Some(folder), Some(totals)) = (text(cache_folder), text(totals)) {
        crate::save_totals(folder, totals);
    }
}

/// Opens the cache index of `folder`, or with `owned` zero closes it and makes
/// none. Returns `{"code":0,"notices":[…]}` or `{"code":<negative>,"error":…}`;
/// null for a bad pointer.
///
/// # Safety
/// `folder` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_index_start(
    folder: *const c_char,
    policy: i32,
    capacity: f64,
    owned: i32,
) -> *mut c_char {
    given(text(folder).map(|folder| crate::index_start(folder, policy, capacity, owned != 0)))
}

/// Registers files of the video `owner`; one `<bytes>\t<total>\t<name>` per
/// line. Returns the number indexed or a negative code.
///
/// # Safety
/// Each pointer is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_index_register(
    owner: *const c_char,
    files: *const c_char,
) -> i32 {
    match (text(owner), text(files)) {
        (Some(owner), Some(files)) => crate::index_register(owner, files),
        _ => crate::INVALID_ARGUMENT,
    }
}

/// # Safety
/// `owner` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_index_mark(owner: *const c_char) {
    if let Some(owner) = text(owner) {
        crate::index_mark(owner);
    }
}

/// # Safety
/// `owner` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_index_release(owner: *const c_char) {
    if let Some(owner) = text(owner) {
        crate::index_release(owner);
    }
}

/// # Safety
/// `owner` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_index_remove(owner: *const c_char) -> *mut c_char {
    given(text(owner).and_then(crate::index_remove))
}

#[no_mangle]
pub extern "C" fn rncv_core_index_clear() -> *mut c_char {
    given(crate::index_clear())
}

#[no_mangle]
pub extern "C" fn rncv_core_index_set_limit(capacity: f64) -> i32 {
    crate::index_set_limit(capacity)
}

#[no_mangle]
pub extern "C" fn rncv_core_index_status() -> *mut c_char {
    given(crate::index_status())
}

#[no_mangle]
pub extern "C" fn rncv_core_index_stop() {
    crate::index_stop();
}

/// Lets the developer's policy pick the victims, with `timeout_ms` to answer.
/// `{"code":0}`, or a refusal that names the field.
#[no_mangle]
pub extern "C" fn rncv_core_eviction_start(timeout_ms: f64) -> *mut c_char {
    given(Some(crate::eviction_start(timeout_ms)))
}

/// Puts the protect list (a JSON array of video keys) in force.
///
/// # Safety
/// `keys` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_eviction_protect(keys: *const c_char) -> *mut c_char {
    given(text(keys).map(crate::eviction_protect))
}

/// Back to the built-in policy alone.
#[no_mangle]
pub extern "C" fn rncv_core_eviction_stop() {
    crate::eviction_stop();
}

/// The developer's answer to an eviction request; `victims` is a JSON array.
///
/// # Safety
/// `victims` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_eviction_reply(
    request_id: f64,
    victims: *const c_char,
) -> *mut c_char {
    given(text(victims).map(|victims| crate::eviction_reply(request_id, victims)))
}

/// Every cached video, as JSON.
#[no_mangle]
pub extern "C" fn rncv_core_index_dump() -> *mut c_char {
    given(Some(crate::index_dump()))
}

/// Sets the level and the ring size of the events the poll carries.
///
/// # Safety
/// `level` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_log_configure(
    level: *const c_char,
    ring_size: f64,
) -> *mut c_char {
    given(text(level).map(|level| crate::log_configure(level, ring_size)))
}

/// Sets the prefetch window (videos, from 0), the videos downloading at once
/// (from 1) and whether the downloads go on in the background (non-zero).
#[no_mangle]
pub extern "C" fn rncv_core_prefetch_configure(
    window: f64,
    concurrency: f64,
    background: i32,
) -> *mut c_char {
    given(Some(crate::prefetch_configure(
        window,
        concurrency,
        background != 0,
    )))
}

/// Takes the first `window` of `addresses` (a JSON array of strings) as the
/// videos to download.
///
/// # Safety
/// `addresses` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_prefetch(addresses: *const c_char) -> *mut c_char {
    given(text(addresses).map(crate::prefetch_start))
}

/// Tells the prefetch that the app is in the background (non-zero) or not.
#[no_mangle]
pub extern "C" fn rncv_core_prefetch_app_state(background: i32) -> *mut c_char {
    given(Some(crate::prefetch_app_state(background != 0)))
}

/// What the prefetch is doing, as JSON.
#[no_mangle]
pub extern "C" fn rncv_core_prefetch_status() -> *mut c_char {
    given(Some(crate::prefetch_status()))
}

/// Puts the key rules (a JSON array) in force.
///
/// # Safety
/// `rules` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_key_rules(rules: *const c_char) -> *mut c_char {
    given(text(rules).map(crate::key_rules_set))
}

/// Puts the origin header rules (a JSON array) in force.
///
/// # Safety
/// `rules` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_origin_headers(rules: *const c_char) -> *mut c_char {
    given(text(rules).map(crate::origin_headers_set))
}

/// The cache key of `address` and the rule that shaped it, as JSON.
///
/// # Safety
/// `address` is null or a NUL-terminated string that outlives the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_explain_key(address: *const c_char) -> *mut c_char {
    given(text(address).map(crate::explain_key))
}

/// Frees a string of any `rncv_core_*` function that returns one.
///
/// # Safety
/// `text` is null or such a string, not freed before.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_free(text: *mut c_char) {
    if !text.is_null() {
        drop(CString::from_raw(text));
    }
}

/// Orders parameters by name as `localeCompare` does on Apple platforms: with
/// the collation of the current locale.
#[cfg(target_vendor = "apple")]
pub(crate) fn sort_by_name(pairs: &mut [(String, String)]) {
    use core_foundation_sys::base::{kCFAllocatorDefault, CFRange, CFRelease};
    use core_foundation_sys::locale::CFLocaleCopyCurrent;
    use core_foundation_sys::string::{
        kCFCompareLocalized, kCFStringEncodingUTF8, CFStringCompareWithOptionsAndLocale,
        CFStringCreateWithBytes, CFStringGetLength, CFStringRef,
    };

    fn string(text: &str) -> CFStringRef {
        // SAFETY: the bytes are valid UTF-8 of the given length.
        unsafe {
            CFStringCreateWithBytes(
                kCFAllocatorDefault,
                text.as_ptr(),
                text.len() as isize,
                kCFStringEncodingUTF8,
                0,
            )
        }
    }

    // SAFETY: every string and the locale are checked, used and released here.
    unsafe {
        let locale = CFLocaleCopyCurrent();
        pairs.sort_by(|(a, _), (b, _)| {
            let (left, right) = (string(a), string(b));
            let order = if left.is_null() || right.is_null() {
                a.cmp(b)
            } else {
                let whole = CFRange::init(0, CFStringGetLength(left));
                let result = CFStringCompareWithOptionsAndLocale(
                    left,
                    right,
                    whole,
                    kCFCompareLocalized,
                    locale,
                );
                (result as isize).cmp(&0)
            };
            for text in [left, right] {
                if !text.is_null() {
                    CFRelease(text.cast());
                }
            }
            order
        });
        if !locale.is_null() {
            CFRelease(locale.cast());
        }
    }
}

/// No app runs on other hosts; they only have to compile.
#[cfg(not(target_vendor = "apple"))]
pub(crate) fn sort_by_name(pairs: &mut [(String, String)]) {
    pairs.sort_by(|(a, _), (b, _)| a.cmp(b));
}
