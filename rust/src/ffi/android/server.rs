//! JNI entry points that start, poll and stop the server.

use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jint, jstring, JNI_FALSE};
use jni::JNIEnv;

use super::{given, use_platform_log};

/// Starts a server that keeps nothing and answers only requests that carry its
/// secret. Returns its port, or a negative code.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_start<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
    port: jint,
) -> jint {
    use_platform_log();
    crate::start(port)
}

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
