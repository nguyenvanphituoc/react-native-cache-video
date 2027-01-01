//! The JNI side of the transport: the Kotlin `OriginTransport` makes the hops,
//! and tells back through the `hop*` methods of `RustCore` what arrived.

use std::net::IpAddr;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

use jni::objects::{GlobalRef, JByteArray, JObject, JString, JValue};
use jni::sys::{jboolean, jint, jlong, JNI_FALSE, JNI_TRUE};
use jni::{JNIEnv, JavaVM};

use super::{sort, use_platform_log, JAVA};
use crate::model::origin::{Flow, Guard, HopRequest, OriginError, Platform, Relay};
use crate::model::policy::cache_name;

/// The Kotlin object, and the machine to reach it from the core's threads.
struct Kotlin {
    java: JavaVM,
    transport: GlobalRef,
}

impl Kotlin {
    /// `call` on an attached thread, with its local references dropped after.
    fn call(
        &self,
        call: impl FnOnce(&mut JNIEnv, &JObject) -> jni::errors::Result<()>,
    ) -> Result<(), ()> {
        let mut env = self.java.attach_current_thread_as_daemon().map_err(drop)?;
        let done = env.with_local_frame(16, |env| call(env, self.transport.as_obj()));
        if done.is_err() {
            let _ = env.exception_clear();
        }
        done.map_err(drop)
    }

    fn call_with_id(&self, name: &str, id: u64) {
        let _ = self.call(|env, transport| {
            env.call_method(transport, name, "(J)V", &[JValue::Long(id as jlong)])?;
            Ok(())
        });
    }
}

impl Platform for Kotlin {
    fn start(&self, id: u64, request: &HopRequest) {
        let mut lines = String::new();
        for (name, value) in &request.headers {
            lines.push_str(name.as_str());
            lines.push(':');
            lines.push_str(&String::from_utf8_lossy(value.as_bytes()));
            lines.push('\n');
        }
        let started = self.call(|env, transport| {
            let method = env.new_string(request.method.as_str())?;
            let url = env.new_string(request.url.as_str())?;
            let lines = env.new_string(&lines)?;
            env.call_method(
                transport,
                "start",
                "(JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;Z)V",
                &[
                    JValue::Long(id as jlong),
                    JValue::Object(&method),
                    JValue::Object(&url),
                    JValue::Object(&lines),
                    JValue::Bool(jboolean::from(request.allow_private)),
                ],
            )?;
            Ok(())
        });
        if started.is_err() {
            Relay::shared().finish(id, Err(OriginError::Unreachable), 0);
        }
    }

    fn resume(&self, id: u64) {
        self.call_with_id("resume", id);
    }

    fn cancel(&self, id: u64) {
        self.call_with_id("cancel", id);
    }
}

/// Gives the core the app's network stack; calling again is harmless.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_installTransport<'local>(
    env: JNIEnv<'local>,
    _this: JObject<'local>,
    transport: JObject<'local>,
) -> jboolean {
    use_platform_log();
    let installed = catch_unwind(AssertUnwindSafe(|| {
        let java = env.get_java_vm()?;
        // The sort of the parameters reaches Java too.
        let _ = JAVA.set(env.get_java_vm()?);
        cache_name::order_with(sort::sort_by_name);
        let transport = env.new_global_ref(&transport)?;
        Relay::shared().attach(Arc::new(Kotlin { java, transport }));
        jni::errors::Result::Ok(())
    }));
    match installed {
        Ok(Ok(())) => JNI_TRUE,
        _ => {
            let _ = env.exception_clear();
            JNI_FALSE
        }
    }
}

/// The status and headers of a hop, one `name:value` per line.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_hopResponse<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    id: jlong,
    status: jint,
    headers: JString<'local>,
    flags: jint,
) {
    let headers = env.get_string(&headers).ok().map(String::from);
    let _ = catch_unwind(move || match headers {
        Some(headers) => {
            let status = u16::try_from(status).unwrap_or(0);
            let flags = flags as u32;
            Relay::shared().respond(id as u64, status, headers.as_bytes(), flags);
        }
        None => Relay::shared().finish(id as u64, Err(OriginError::Unreachable), 0),
    });
}

/// The first `length` bytes of `data`: 0 to go on, 1 to wait for `resume`, 2 to
/// stop the hop.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_hopData<'local>(
    env: JNIEnv<'local>,
    _this: JObject<'local>,
    id: jlong,
    data: JByteArray<'local>,
    length: jint,
) -> jint {
    let flow = catch_unwind(AssertUnwindSafe(|| {
        let mut bytes = vec![0i8; usize::try_from(length).unwrap_or(0)];
        match env.get_byte_array_region(&data, 0, &mut bytes) {
            // A Java byte is the same eight bits.
            Ok(()) => {
                let bytes: Vec<u8> = bytes.into_iter().map(|byte| byte as u8).collect();
                Relay::shared().data(id as u64, &bytes)
            }
            Err(_) => {
                let _ = env.exception_clear();
                Relay::shared().finish(id as u64, Err(OriginError::Unreachable), 0);
                Flow::Gone
            }
        }
    }));
    match flow {
        Ok(Flow::Go) => 0,
        Ok(Flow::Pause) => 1,
        _ => 2,
    }
}

/// The end of a hop: 0 with no fault, 1 unreachable, 2 certificate refused,
/// 3 private address.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_hopEnd<'local>(
    _env: JNIEnv<'local>,
    _this: JObject<'local>,
    id: jlong,
    error: jint,
) {
    let end = match error {
        0 => Ok(()),
        2 => Err(OriginError::CertificateRefused),
        3 => Err(OriginError::PrivateAddress),
        _ => Err(OriginError::Unreachable),
    };
    let _ = catch_unwind(|| Relay::shared().finish(id as u64, end, 0));
}

/// Whether the core lets a connection go to `address`, an IP address.
#[no_mangle]
pub extern "system" fn Java_com_cachevideo_RustCore_addressAllowed<'local>(
    mut env: JNIEnv<'local>,
    _this: JObject<'local>,
    address: JString<'local>,
) -> jboolean {
    let address = env.get_string(&address).ok().map(String::from);
    let allowed = address
        .and_then(|address| address.parse::<IpAddr>().ok())
        .is_some_and(|address| (Guard::of_this_build().allows)(address));
    match allowed {
        true => JNI_TRUE,
        false => JNI_FALSE,
    }
}
