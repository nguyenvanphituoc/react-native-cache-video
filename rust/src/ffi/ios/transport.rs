//! The C side of the transport: the app gives the three calls the core makes,
//! and tells back through `rncv_core_hop_*` what arrived. See `rncv_core.h`.

use std::ffi::{c_char, CString};
use std::sync::Arc;

use crate::model::origin::{Flow, HopRequest, OriginError, Platform, Relay};

type Start = extern "C" fn(u64, *const c_char, *const c_char, *const u8, usize, i32);
type One = extern "C" fn(u64);

struct Calls {
    start: Start,
    resume: One,
    cancel: One,
}

impl Platform for Calls {
    fn start(&self, id: u64, request: &HopRequest) {
        let method = CString::new(request.method.as_str());
        let url = CString::new(request.url.as_str());
        // Neither holds a zero byte: one is a token, the other is encoded.
        let (Ok(method), Ok(url)) = (method, url) else {
            return Relay::shared().finish(id, Err(OriginError::Unreachable), 0);
        };
        let mut lines = Vec::new();
        for (name, value) in &request.headers {
            lines.extend_from_slice(name.as_str().as_bytes());
            lines.push(b':');
            lines.extend_from_slice(value.as_bytes());
            lines.push(b'\n');
        }
        let allow_private = i32::from(request.allow_private);
        (self.start)(
            id,
            method.as_ptr(),
            url.as_ptr(),
            lines.as_ptr(),
            lines.len(),
            allow_private,
        );
    }

    fn resume(&self, id: u64) {
        (self.resume)(id);
    }

    fn cancel(&self, id: u64) {
        (self.cancel)(id);
    }
}

/// Gives the core the app's network stack. Call it before a server is started.
/// A null argument changes nothing.
#[no_mangle]
pub extern "C" fn rncv_core_set_transport(
    start: Option<Start>,
    resume: Option<One>,
    cancel: Option<One>,
) {
    if let (Some(start), Some(resume), Some(cancel)) = (start, resume, cancel) {
        Relay::shared().attach(Arc::new(Calls {
            start,
            resume,
            cancel,
        }));
    }
}

/// The bytes behind `pointer`.
///
/// # Safety
/// `pointer` is null or points to `length` bytes that outlive the result.
unsafe fn bytes<'a>(pointer: *const u8, length: usize) -> &'a [u8] {
    match pointer.is_null() {
        true => &[],
        false => std::slice::from_raw_parts(pointer, length),
    }
}

/// The status and headers of a hop.
///
/// # Safety
/// `headers` is null or points to `length` bytes that outlive the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_hop_response(
    id: u64,
    status: i32,
    headers: *const u8,
    length: usize,
    flags: u32,
) {
    let status = u16::try_from(status).unwrap_or(0);
    Relay::shared().respond(id, status, bytes(headers, length), flags);
}

/// The next bytes of a body: 0 to go on, 1 to pause, 2 to stop the hop.
///
/// # Safety
/// `data` is null or points to `length` bytes that outlive the call.
#[no_mangle]
pub unsafe extern "C" fn rncv_core_hop_data(id: u64, data: *const u8, length: usize) -> i32 {
    match Relay::shared().data(id, bytes(data, length)) {
        Flow::Go => 0,
        Flow::Pause => 1,
        Flow::Gone => 2,
    }
}

/// The end of a hop: 0 with no fault, 1 unreachable, 2 certificate refused,
/// 3 private address.
#[no_mangle]
pub extern "C" fn rncv_core_hop_end(id: u64, error: i32, flags: u32) {
    let end = match error {
        0 => Ok(()),
        2 => Err(OriginError::CertificateRefused),
        3 => Err(OriginError::PrivateAddress),
        _ => Err(OriginError::Unreachable),
    };
    Relay::shared().finish(id, end, flags);
}
