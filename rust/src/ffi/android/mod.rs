//! JNI entry points of the Kotlin object `com.cachevideo.RustCore`, the Android
//! platform log, and the Android side of the parameter order. A call that can
//! lead to a line in the log names that log first.

use std::ffi::{c_char, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::OnceLock;

use jni::objects::JObject;
use jni::sys::{jboolean, jstring, JNI_FALSE, JNI_TRUE};
use jni::{JNIEnv, JavaVM};

use crate::model::policy::cache_name;
use crate::model::{log_ring, origin};

mod features;
mod indexing;
mod server;
mod sort;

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

/// The one-time start-up of the platform certificate verifier. Pass the
/// application context; calling again is harmless.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_init<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    context: JObject<'local>,
) -> jboolean {
    use_platform_log();
    if let Ok(java) = env.get_java_vm() {
        let _ = JAVA.set(java);
        cache_name::order_with(sort::sort_by_name);
    }
    let started = catch_unwind(AssertUnwindSafe(|| {
        rustls_platform_verifier::android::init_with_env(&mut env, context).is_ok()
    }))
    .unwrap_or(false);
    if started {
        origin::verifier_started();
        JNI_TRUE
    } else {
        let _ = env.exception_clear();
        JNI_FALSE
    }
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
