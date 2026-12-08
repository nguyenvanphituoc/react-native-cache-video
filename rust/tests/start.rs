//! The server is started once per process, so these checks share one test.

mod common;

use std::ffi::CString;
use std::fs;

use common::{get, scratch};
use rncv_spike::ios::{rncv_spike_certificate, rncv_spike_free, rncv_spike_start};

#[test]
fn c_entry_points_start_one_server() {
    let base = scratch("start");
    let root = base.join("www");
    let log = base.join("log");
    let c = |path: &std::path::Path| CString::new(path.to_str().unwrap()).unwrap();
    let (root_c, log_c) = (c(&root), c(&log));

    unsafe {
        assert_eq!(
            rncv_spike_start(std::ptr::null(), log_c.as_ptr()),
            rncv_spike::INVALID_ARGUMENT
        );
        assert_eq!(
            rncv_spike_start(root_c.as_ptr(), log_c.as_ptr()),
            rncv_spike::SAMPLE_NOT_FOUND
        );
    }
    fs::create_dir_all(root.join("sample")).unwrap();
    fs::write(root.join("sample/index.m3u8"), "#EXTM3U\n").unwrap();
    fs::write(root.join("sample/video.mp4"), "video").unwrap();

    let first = unsafe { rncv_spike_start(root_c.as_ptr(), log_c.as_ptr()) };
    let second = unsafe { rncv_spike_start(root_c.as_ptr(), log_c.as_ptr()) };
    assert!(first > 0);
    assert_eq!(first, second);
    assert_eq!(
        get(first as u16, "/sample/video.mp4", None).body,
        b"video"
    );

    // A refused address needs no network.
    let url = CString::new("http://example.com/").unwrap();
    unsafe {
        let result = rncv_spike_certificate(url.as_ptr());
        let text = std::ffi::CStr::from_ptr(result).to_str().unwrap();
        assert!(text.starts_with("failed: "), "{text}");
        rncv_spike_free(result);
    }
}
