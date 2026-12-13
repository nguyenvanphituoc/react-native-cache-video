//! JNI entry points of the Kotlin object `com.cachevideo.RustCore`, and the
//! Android side of the parameter order.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use jni::objects::JObject;
use jni::sys::{jboolean, jstring, JNI_FALSE, JNI_TRUE};
use jni::{JNIEnv, JavaVM};

mod features;
mod indexing;
mod server;
mod sort;

pub(crate) use sort::sort_by_name;

static VERIFIER_READY: AtomicBool = AtomicBool::new(false);
static JAVA: OnceLock<JavaVM> = OnceLock::new();

pub(crate) fn verifier_ready() -> bool {
    VERIFIER_READY.load(Ordering::Acquire)
}

/// The one-time start-up of the platform certificate verifier. Pass the
/// application context; calling again is harmless.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_init<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    context: JObject<'local>,
) -> jboolean {
    if let Ok(java) = env.get_java_vm() {
        let _ = JAVA.set(java);
    }
    let started = catch_unwind(AssertUnwindSafe(|| {
        rustls_platform_verifier::android::init_with_env(&mut env, context).is_ok()
    }))
    .unwrap_or(false);
    if started {
        VERIFIER_READY.store(true, Ordering::Release);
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
