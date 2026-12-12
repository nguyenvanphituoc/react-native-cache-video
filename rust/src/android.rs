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

/// Starts a server that keeps nothing and answers only requests that carry its
/// secret. Returns its port, or a negative code.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_start<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
    port: jint,
) -> jint {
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
