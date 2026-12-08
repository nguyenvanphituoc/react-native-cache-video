//! C entry points, declared in `include/rncv_spike.h`.

use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::path::Path;

use crate::{StartError, INVALID_ARGUMENT, NO_SERVER, SAMPLE_NOT_FOUND};

/// # Safety
/// `pointer` is null or a NUL-terminated string that outlives the call.
unsafe fn text<'a>(pointer: *const c_char) -> Option<&'a str> {
    if pointer.is_null() {
        return None;
    }
    CStr::from_ptr(pointer).to_str().ok()
}

/// Returns the port of the loopback server, or a negative code.
///
/// # Safety
/// Both arguments are null or NUL-terminated strings.
#[no_mangle]
pub unsafe extern "C" fn rncv_spike_start(
    root_dir: *const c_char,
    log_dir: *const c_char,
) -> i32 {
    let (Some(root), Some(log)) = (text(root_dir), text(log_dir)) else {
        return INVALID_ARGUMENT;
    };
    match crate::start(Path::new(root), Path::new(log)) {
        Ok(port) => i32::from(port),
        Err(StartError::SampleNotFound) => SAMPLE_NOT_FOUND,
        Err(StartError::NoServer(_)) => NO_SERVER,
    }
}

/// Returns `ok ...` or `failed: ...`. Free it with [`rncv_spike_free`].
///
/// # Safety
/// `url` is null or a NUL-terminated string.
#[no_mangle]
pub unsafe extern "C" fn rncv_spike_certificate(url: *const c_char) -> *mut c_char {
    let result = match text(url) {
        Some(url) => crate::certificate::check(url),
        None => "failed: no address".to_string(),
    };
    CString::new(result.replace('\0', " "))
        .unwrap_or_default()
        .into_raw()
}

/// # Safety
/// `value` is null or came from [`rncv_spike_certificate`] and is freed once.
#[no_mangle]
pub unsafe extern "C" fn rncv_spike_free(value: *mut c_char) {
    if !value.is_null() {
        drop(CString::from_raw(value));
    }
}
