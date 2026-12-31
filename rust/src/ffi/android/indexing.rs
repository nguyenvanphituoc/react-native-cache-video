//! JNI entry points of the index and the developer's eviction policy.

use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jint, jstring, JNI_FALSE};
use jni::JNIEnv;

use super::{given, use_platform_log};

/// The index calls of `RustCore`; each is the `rncv_core_index_*` call of the C
/// header of the same name, with the same results.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexStart<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    folder: JString<'local>,
    policy: jint,
    capacity: f64,
    owned: jboolean,
) -> jstring {
    use_platform_log();
    let folder = env.get_string(&folder).ok().map(String::from);
    let answer =
        folder.map(|folder| crate::index_start(&folder, policy, capacity, owned != JNI_FALSE));
    given(&mut env, answer)
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexRegister<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    owner: JString<'local>,
    files: JString<'local>,
) -> jint {
    let mut text = |value: &JString| env.get_string(value).ok().map(String::from);
    match (text(&owner), text(&files)) {
        (Some(owner), Some(files)) => crate::index_register(&owner, &files),
        _ => {
            let _ = env.exception_clear();
            crate::INVALID_ARGUMENT
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexMark<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    owner: JString<'local>,
) {
    match env.get_string(&owner).ok().map(String::from) {
        Some(owner) => crate::index_mark(&owner),
        None => {
            let _ = env.exception_clear();
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexRelease<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    owner: JString<'local>,
) {
    match env.get_string(&owner).ok().map(String::from) {
        Some(owner) => crate::index_release(&owner),
        None => {
            let _ = env.exception_clear();
        }
    }
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexRemove<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    owner: JString<'local>,
) -> jstring {
    let owner = env.get_string(&owner).ok().map(String::from);
    given(
        &mut env,
        owner.and_then(|owner| crate::index_remove(&owner)),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexClear<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, crate::index_clear())
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexSetLimit<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
    capacity: f64,
) -> jint {
    crate::index_set_limit(capacity)
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexStatus<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, crate::index_status())
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexStop<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
) {
    crate::index_stop();
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_evictionStart<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    timeout_ms: f64,
) -> jstring {
    given(&mut env, Some(crate::eviction_start(timeout_ms)))
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_evictionProtect<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    keys: JString<'local>,
) -> jstring {
    let keys = env.get_string(&keys).ok().map(String::from);
    given(&mut env, keys.map(|keys| crate::eviction_protect(&keys)))
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_evictionStop<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
) {
    crate::eviction_stop();
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_evictionReply<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    request_id: f64,
    victims: JString<'local>,
) -> jstring {
    let victims = env.get_string(&victims).ok().map(String::from);
    given(
        &mut env,
        victims.map(|victims| crate::eviction_reply(request_id, &victims)),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_indexDump<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, Some(crate::index_dump()))
}
