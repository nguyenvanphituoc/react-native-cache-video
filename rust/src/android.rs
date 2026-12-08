//! JNI entry points for the Kotlin object `com.cachevideo.RustSpikeNative`:
//!
//! ```kotlin
//! object RustSpikeNative {
//!   init { System.loadLibrary("rncv_spike") }
//!   external fun init(context: Context): Boolean
//!   external fun start(rootDir: String, logDir: String): Int
//!   external fun certificate(url: String): String
//! }
//! ```

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jint, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;

use crate::{StartError, INVALID_ARGUMENT, NO_SERVER, SAMPLE_NOT_FOUND};

static VERIFIER_READY: AtomicBool = AtomicBool::new(false);

pub(crate) fn verifier_ready() -> bool {
    VERIFIER_READY.load(Ordering::Acquire)
}

fn text(env: &mut JNIEnv, value: &JString) -> Option<String> {
    env.get_string(value).ok().map(Into::into)
}

/// The one-time start-up of the platform certificate verifier. Pass the
/// application context; calling again is harmless.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustSpikeNative_init<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    context: JObject<'local>,
) -> jboolean {
    if rustls_platform_verifier::android::init_with_env(&mut env, context).is_ok() {
        VERIFIER_READY.store(true, Ordering::Release);
        JNI_TRUE
    } else {
        let _ = env.exception_clear();
        JNI_FALSE
    }
}

/// Returns the port of the loopback server, or a negative code: -1 invalid
/// argument, -2 sample not found, -3 no server.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustSpikeNative_start<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    root_dir: JString<'local>,
    log_dir: JString<'local>,
) -> jint {
    let (Some(root), Some(log)) = (text(&mut env, &root_dir), text(&mut env, &log_dir)) else {
        return INVALID_ARGUMENT;
    };
    match crate::start(&PathBuf::from(root), &PathBuf::from(log)) {
        Ok(port) => jint::from(port),
        Err(StartError::SampleNotFound) => SAMPLE_NOT_FOUND,
        Err(StartError::NoServer(_)) => NO_SERVER,
    }
}

/// Returns `ok ...` or `failed: ...`. Blocks: call it off the main thread.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustSpikeNative_certificate<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    url: JString<'local>,
) -> jstring {
    let result = match text(&mut env, &url) {
        Some(url) => crate::certificate::check(&url),
        None => "failed: no address".to_string(),
    };
    env.new_string(result)
        .map(JString::into_raw)
        .unwrap_or(std::ptr::null_mut())
}
