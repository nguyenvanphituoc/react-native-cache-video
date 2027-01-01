//! Faults: what the log says, a panic inside a request, bad values at the C
//! entry points, and the build setting that lets a panic be caught.

mod common;

use std::ffi::{c_char, CString};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, Once};
use std::time::Duration;

use common::{caching, denylist, eventually, Folder, Player, Upstream};
use rncv_core::ios::{
    rncv_core_cancel, rncv_core_free, rncv_core_save_totals, rncv_core_serve, rncv_core_stop,
};
use rncv_core::origin::{Guard, Origin};
use rncv_core::server::{Cache, Server};
use rncv_core::INVALID_ARGUMENT;

static LINES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Collects the log lines of every test of this file.
fn collect_log() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        rncv_core::log::send_to(|line| LINES.lock().unwrap().push(line.to_string()));
    });
}

fn lines_with(text: &str) -> Vec<String> {
    let lines = LINES.lock().unwrap();
    lines.iter().filter(|l| l.contains(text)).cloned().collect()
}

#[test]
fn log_lines_carry_host_and_file_name_at_most() {
    collect_log();
    let upstream = Upstream::new(|head, stream| {
        let status = if head.contains("missing") { 404 } else { 200 };
        common::respond(
            stream,
            status,
            "",
            b"#EXTM3U\nlogged-segment.ts?sig=SECRET\n",
        );
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();
    let address = |name: &str| {
        format!(
            "http://user:SECRET@127.0.0.1:{}/private-folder/{name}?token=SECRET&x=SECRET#SECRET",
            upstream.port
        )
    };

    for name in ["logged.m3u8", "logged.ts", "logged-missing.ts"] {
        Player::get(port, &address(name)).finish();
    }
    // Refused before anything is asked, and an origin that is not there.
    Player::get(port, "ftp://host/logged-refused?token=SECRET").finish();
    Player::get(port, "http://127.0.0.1:1/logged-gone.ts?token=SECRET").finish();

    eventually("the download line", || {
        !lines_with("\"event\":\"download\",\"module\":\"rncv-core\"").is_empty()
    });
    for name in [
        "logged.m3u8",
        "logged.ts",
        "logged-missing.ts",
        "logged-gone.ts",
    ] {
        let resource = format!("\"resource\":\"127.0.0.1/{name}\"");
        let said = lines_with(&resource);
        assert!(!said.is_empty(), "{name}: {:?}", lines_with(""));
        for line in said {
            assert!(line.starts_with("APPLOG {"), "{line}");
            assert!(line.contains("\"requestId\":"), "{line}");
        }
    }
    assert!(!lines_with("\"status\":404").is_empty());
    assert!(!lines_with("\"event\":\"server_started\"").is_empty());
    for part in ["SECRET", "?", "token", "private-folder", "__hls"] {
        assert!(
            lines_with(part).is_empty(),
            "{part}: {:?}",
            lines_with(part)
        );
    }
}

static FAULT: AtomicBool = AtomicBool::new(false);

/// Asked about the address of every hop to the test origin.
fn faulty_guard(_: IpAddr) -> bool {
    if FAULT.swap(false, Ordering::SeqCst) {
        panic!("fault at http://127.0.0.1/boom.ts?token=PANIC-SECRET");
    }
    true
}

#[test]
fn a_panic_in_a_request_is_an_error_answer_and_the_server_goes_on() {
    collect_log();
    let upstream = Upstream::serving(200, b"#EXTM3U\n");
    let folder = Folder::new();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    let guard = Guard {
        allows: faulty_guard,
        ..Guard::public_only()
    };
    let origin = Origin::guarded_by(Duration::from_secs(30), guard).unwrap();
    let server = Server::caching(0, origin, cache).unwrap();
    let port = server.port();

    let usual = std::panic::take_hook();
    rncv_core::log::quiet_panics();
    // In the request's own task, in the download it starts, and in a request
    // that is passed to the origin.
    let mut statuses = Vec::new();
    for (path, range) in [
        ("/f.m3u8", ""),
        ("/f.ts", ""),
        ("/g.ts", "Range: bytes=1-\r\n"),
    ] {
        let target = common::proxied(&upstream.url(path));
        FAULT.store(true, Ordering::SeqCst);
        let first = Player::ask(port, "GET", &target, range).status();
        let again = Player::ask(port, "GET", &target, range).status();
        statuses.push((path, first, again));
    }
    std::panic::set_hook(usual);

    assert_eq!(
        statuses,
        [
            ("/f.m3u8", 500, 200),
            ("/f.ts", 502, 200),
            ("/g.ts", 500, 200)
        ]
    );
    assert!(server.is_alive());
    assert!(!lines_with("\"event\":\"panic\"").is_empty());
    assert!(lines_with("PANIC-SECRET").is_empty());
}

#[test]
fn bad_values_at_the_c_entry_points_give_an_error_code() {
    collect_log();
    let folder = Folder::new();
    let good = CString::new(folder.0.to_str().unwrap()).unwrap();
    let list = CString::new("token\n").unwrap();
    let empty = CString::new("").unwrap();
    let relative = CString::new("cache").unwrap();
    let not_utf8 = CString::new([b'/', 0xff, 0xfe]).unwrap();
    let null: *const c_char = std::ptr::null();

    // SAFETY: every pointer is null or a string that outlives the calls.
    unsafe {
        for (cache, denied) in [
            (null, list.as_ptr()),
            (good.as_ptr(), null),
            (empty.as_ptr(), list.as_ptr()),
            (relative.as_ptr(), list.as_ptr()),
            (not_utf8.as_ptr(), list.as_ptr()),
            (good.as_ptr(), not_utf8.as_ptr()),
        ] {
            assert_eq!(rncv_core_serve(0, cache, denied), INVALID_ARGUMENT);
        }
        assert!(rncv_core_cancel(null, 0).is_null());
        assert!(rncv_core_cancel(not_utf8.as_ptr(), 1).is_null());
        rncv_core_save_totals(null, null);
        rncv_core_save_totals(good.as_ptr(), not_utf8.as_ptr());
        rncv_core_save_totals(empty.as_ptr(), empty.as_ptr());
        rncv_core_free(std::ptr::null_mut());

        // An empty denylist is a value, not a fault.
        assert!(rncv_core_serve(0, good.as_ptr(), empty.as_ptr()) > 0);
    }
    rncv_core_stop();
}

#[test]
fn the_release_profile_unwinds() {
    let manifest = include_str!("../Cargo.toml");
    let release = manifest
        .split("\n[")
        .find(|section| section.starts_with("profile.release]"))
        .expect("a release profile");
    assert!(
        release.lines().any(|line| line == "panic = \"unwind\""),
        "{release}"
    );
}
