//! The core's log, one line per event in the platform log. An origin address is
//! never in it: at most its host and file name.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use reqwest::Url;

static SINK: OnceLock<fn(&str)> = OnceLock::new();

/// Sends the lines to `sink` instead of the platform log. The first call counts.
pub fn send_to(sink: fn(&str)) {
    let _ = SINK.set(sink);
}

/// A panic message can quote an address, so only where it happened is logged.
pub fn quiet_panics() {
    std::panic::set_hook(Box::new(|panic| {
        let at = panic.location().map_or_else(String::new, |at| {
            format!(",\"at\":\"{}:{}\"", at.file(), at.line())
        });
        write("error", "panic", &at);
    }));
}

/// The identifier of one request, in every line about it.
pub(crate) fn next_request() -> u64 {
    static REQUESTS: AtomicU64 = AtomicU64::new(1);
    REQUESTS.fetch_add(1, Ordering::Relaxed)
}

/// What a line may say about `address`: `host/file name`.
pub(crate) fn resource(address: &str) -> String {
    // The parser percent-encodes quotes and control characters of a path.
    let Ok(url) = Url::parse(address) else {
        return String::new();
    };
    let host = url.host_str().unwrap_or("");
    let file = url.path().rsplit('/').next().unwrap_or("");
    format!("{host}/{file}")
}

/// `fields` are more JSON members, each with its comma before it.
pub(crate) fn write(level: &str, event: &str, fields: &str) {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_millis());
    let line = format!(
        "APPLOG {{\"ts\":{ts},\"level\":\"{level}\",\"event\":\"{event}\",\
         \"module\":\"rncv-core\"{fields}}}"
    );
    SINK.get().copied().unwrap_or(platform)(&line);
}

#[cfg(target_os = "android")]
fn platform(line: &str) {
    use std::ffi::{c_char, CString};
    const INFO: i32 = 4;
    #[link(name = "log")]
    extern "C" {
        fn __android_log_write(priority: i32, tag: *const c_char, text: *const c_char) -> i32;
    }
    if let Ok(line) = CString::new(line) {
        // SAFETY: both strings are NUL-terminated and outlive the call.
        unsafe { __android_log_write(INFO, c"rncv-core".as_ptr(), line.as_ptr()) };
    }
}

#[cfg(target_vendor = "apple")]
fn platform(line: &str) {
    use std::ffi::{c_char, CString};
    const NOTICE: i32 = 5;
    extern "C" {
        fn syslog(priority: i32, format: *const c_char, ...);
    }
    if let Ok(line) = CString::new(line) {
        // SAFETY: the format takes one string, and both are NUL-terminated.
        unsafe { syslog(NOTICE, c"%s".as_ptr(), line.as_ptr()) };
    }
}

#[cfg(not(any(target_os = "android", target_vendor = "apple")))]
fn platform(line: &str) {
    eprintln!("{line}");
}
