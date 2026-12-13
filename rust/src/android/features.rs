//! JNI entry points of the log, prefetch and key rules.

use jni::objects::{JObject, JString};
use jni::sys::{jint, jstring};
use jni::JNIEnv;

use super::given;

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_logConfigure<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    level: JString<'local>,
    ring_size: f64,
) -> jstring {
    let level = env.get_string(&level).ok().map(String::from);
    given(
        &mut env,
        level.map(|level| crate::log_configure(&level, ring_size)),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_prefetchConfigure<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    window: f64,
    concurrency: f64,
    background: jint,
) -> jstring {
    given(
        &mut env,
        Some(crate::prefetch_configure(
            window,
            concurrency,
            background != 0,
        )),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_prefetch<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    addresses: JString<'local>,
) -> jstring {
    let addresses = env.get_string(&addresses).ok().map(String::from);
    given(
        &mut env,
        addresses.map(|addresses| crate::prefetch_start(&addresses)),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_prefetchAppState<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    background: jint,
) -> jstring {
    given(&mut env, Some(crate::prefetch_app_state(background != 0)))
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_prefetchStatus<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
) -> jstring {
    given(&mut env, Some(crate::prefetch_status()))
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_keyRules<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    rules: JString<'local>,
) -> jstring {
    let rules = env.get_string(&rules).ok().map(String::from);
    given(&mut env, rules.map(|rules| crate::key_rules_set(&rules)))
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_originHeaders<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    rules: JString<'local>,
) -> jstring {
    let rules = env.get_string(&rules).ok().map(String::from);
    given(
        &mut env,
        rules.map(|rules| crate::origin_headers_set(&rules)),
    )
}

#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_explainKey<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    address: JString<'local>,
) -> jstring {
    let address = env.get_string(&address).ok().map(String::from);
    given(
        &mut env,
        address.map(|address| crate::explain_key(&address)),
    )
}
