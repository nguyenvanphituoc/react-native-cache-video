//! JNI entry points of the Kotlin object `com.cachevideo.RustCore`, the Android
//! platform log, and the Android side of the parameter order. A call that can
//! lead to a line in the log names that log first.

use std::ffi::{c_char, CString};
use std::sync::OnceLock;

use jni::sys::jstring;
use jni::{JNIEnv, JavaVM};

use crate::model::log_ring;

mod features;
mod indexing;
mod server;
mod sort;
mod transport;

static JAVA: OnceLock<JavaVM> = OnceLock::new();

/// Sends the core's lines to logcat.
fn use_platform_log() {
    fn logcat(line: &str) {
        const INFO: i32 = 4;
        #[link(name = "log")]
        extern "C" {
            fn __android_log_write(priority: i32, tag: *const c_char, text: *const c_char) -> i32;
        }
        if let Ok(line) = CString::new(line) {
            // SAFETY: both strings are NUL-terminated and outlive the call.
            unsafe { __android_log_write(INFO, c"rncv-core".as_ptr(), line.as_ptr()) };
        }
    }
    log_ring::platform_is(logcat);
}

/// A Java string, or null.
fn given(env: &mut JNIEnv, text: Option<String>) -> jstring {
    match text.map(|text| env.new_string(text)) {
        Some(Ok(text)) => text.into_raw(),
        _ => {
            let _ = env.exception_clear();
            std::ptr::null_mut()
        }
    }
}
