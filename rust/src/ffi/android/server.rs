//! JNI entry points that start, poll and stop the server.

use jni::objects::{JObject, JString};
use jni::sys::{jint, jstring};
use jni::JNIEnv;

use super::{given, use_platform_log};

/// Starts the app's caching server, which answers only requests that carry its
/// secret. Returns its port, or a negative code.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_serve<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    port: jint,
    cache_folder: JString<'local>,
    denylist: JString<'local>,
) -> jint {
    use_platform_log();
    let mut text = |value: &JString| env.get_string(value).ok().map(String::from);
    match (text(&cache_folder), text(&denylist)) {
        (Some(folder), Some(denylist)) => crate::serve(port, &folder, &denylist, true),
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

/// The reports since the last call, as JSON; null on a fault.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_poll<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, crate::poll())
}

/// The secret of the running guarded server; null when none runs.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_secret<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, crate::secret())
}
