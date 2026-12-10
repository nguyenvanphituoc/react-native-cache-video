//! JNI entry points of the Kotlin object `com.cachevideo.RustCore`, and the
//! Android side of the parameter order.

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use jni::objects::{JObject, JString, JValue};
use jni::sys::{jboolean, jint, jstring, JNI_FALSE, JNI_TRUE};
use jni::{JNIEnv, JavaVM};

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

/// Returns the port of the loopback server, or a negative code.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_start<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
    port: jint,
) -> jint {
    crate::start(port)
}

/// Starts the caching server. Returns its port, or a negative code.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_serve<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    port: jint,
    cache_folder: JString<'local>,
    denylist: JString<'local>,
) -> jint {
    let mut text = |value: &JString| env.get_string(value).ok().map(String::from);
    match (text(&cache_folder), text(&denylist)) {
        (Some(folder), Some(denylist)) => crate::serve(port, &folder, &denylist),
        _ => {
            let _ = env.exception_clear();
            crate::INVALID_ARGUMENT
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_stop<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
) {
    crate::stop();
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

/// The reports since the last call, as JSON; null on a fault.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_poll<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, crate::poll())
}

/// Cancels the writes for a video; the files named for it as a JSON array.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_cancel<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    playlist: JString<'local>,
    listed: jboolean,
) -> jstring {
    let playlist = env.get_string(&playlist).ok().map(String::from);
    let files = playlist.and_then(|playlist| crate::cancel(&playlist, listed != JNI_FALSE));
    given(&mut env, files)
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_saveTotals<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    cache_folder: JString<'local>,
    totals: JString<'local>,
) {
    let mut text = |value: &JString| env.get_string(value).ok().map(String::from);
    match (text(&cache_folder), text(&totals)) {
        (Some(folder), Some(totals)) => crate::save_totals(&folder, &totals),
        _ => {
            let _ = env.exception_clear();
        }
    }
}

/// Orders parameters by name as `localeCompare` does on Android: with the
/// collator of the current locale. Without a Java machine the order stays.
pub(crate) fn sort_by_name(pairs: &mut [(String, String)]) {
    if pairs.len() < 2 {
        return;
    }
    let Some(Ok(mut env)) = JAVA.get().map(JavaVM::attach_current_thread) else {
        return;
    };
    let capacity = i32::try_from(pairs.len()).map_or(i32::MAX, |n| n.saturating_add(8));
    let sorted: jni::errors::Result<()> = env.with_local_frame(capacity, |env| {
        let collator = env
            .call_static_method(
                "java/text/Collator",
                "getInstance",
                "()Ljava/text/Collator;",
                &[],
            )?
            .l()?;
        let mut named = Vec::with_capacity(pairs.len());
        for pair in pairs.iter() {
            named.push((env.new_string(&pair.0)?, pair.clone()));
        }
        named.sort_by(|(a, _), (b, _)| {
            env.call_method(
                &collator,
                "compare",
                "(Ljava/lang/String;Ljava/lang/String;)I",
                &[JValue::Object(a), JValue::Object(b)],
            )
            .and_then(|order| order.i())
            .map_or(std::cmp::Ordering::Equal, |order| order.cmp(&0))
        });
        for (slot, (_, pair)) in pairs.iter_mut().zip(named) {
            *slot = pair;
        }
        Ok(())
    });
    if sorted.is_err() {
        let _ = env.exception_clear();
    }
}
