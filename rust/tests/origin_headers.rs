//! Origin header rules given as JSON. The rules are the core's own, one set for
//! the app, so every test that sets them takes one lock and leaves none behind.
//! The call is the C entry point the iOS module uses.

mod common;

use std::ffi::{c_char, CStr, CString};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::{Folder, Player, Upstream};
use reqwest::header::HeaderMap;
use rncv_core::ios::{rncv_core_free, rncv_core_origin_headers, rncv_core_serve, rncv_core_stop};
use rncv_core::originheaders::OriginHeaders;
use serde_json::Value;

const DEFAULT_DENYLIST: [&str; 2] = ["Expires", "token"];

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn set_rules(json: &str) -> Value {
    let json = CString::new(json).unwrap();
    let pointer = unsafe { rncv_core_origin_headers(json.as_ptr()) };
    assert!(!pointer.is_null());
    // SAFETY: the core returns a NUL-terminated string, freed below.
    let text = unsafe { CStr::from_ptr(pointer as *const c_char) }
        .to_str()
        .unwrap()
        .to_string();
    unsafe { rncv_core_free(pointer) };
    serde_json::from_str(&text).unwrap()
}

/// A caching server of the core, with the lock and no rules; both are given
/// back when it is dropped.
struct Session {
    port: i32,
    _folder: Folder,
    _lock: MutexGuard<'static, ()>,
}

impl Session {
    fn new() -> Self {
        let lock = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
        assert_eq!(set_rules("[]")["code"], 0);
        let folder = Folder::new();
        let path = CString::new(folder.0.to_str().unwrap()).unwrap();
        let denylist = CString::new(DEFAULT_DENYLIST.join("\n") + "\n").unwrap();
        let port = unsafe { rncv_core_serve(0, path.as_ptr(), denylist.as_ptr()) };
        assert!(port > 0, "{port}");
        Self {
            port,
            _folder: folder,
            _lock: lock,
        }
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        rncv_core_stop();
        set_rules("[]");
    }
}

fn head_has(head: &str, name: &str, value: &str) -> bool {
    head.lines().any(|line| {
        line.split_once(':')
            .is_some_and(|(k, v)| k.eq_ignore_ascii_case(name) && v.trim() == value)
    })
}

fn sent_to(rules: &str, host: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    OriginHeaders::from_json(rules)
        .unwrap()
        .apply(host, &mut headers);
    headers
}

#[test]
fn sends_the_headers_of_the_rule_to_its_host() {
    let session = Session::new();
    let set = set_rules(
        r#"[{"host":"127.0.0.1","headers":{"Authorization":"Bearer abc","X-Token":"t"}}]"#,
    );
    assert_eq!(set["code"], 0, "{set}");
    assert_eq!(set["rules"], 1);
    let origin = Upstream::serving(200, b"bytes");
    let (status, _) = Player::get(session.port as u16, &origin.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    let head = origin.head(0);
    assert!(head_has(&head, "authorization", "Bearer abc"), "{head}");
    assert!(head_has(&head, "x-token", "t"), "{head}");
}

#[test]
fn sends_nothing_to_a_host_no_rule_names() {
    let session = Session::new();
    set_rules(r#"[{"host":"cdn.example.com","headers":{"Authorization":"Bearer abc"}}]"#);
    let origin = Upstream::serving(200, b"bytes");
    let (status, _) = Player::get(session.port as u16, &origin.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    let head = origin.head(0).to_ascii_lowercase();
    assert!(!head.contains("authorization"), "{head}");
}

#[test]
fn a_later_rule_wins_for_the_same_header() {
    let headers = sent_to(
        r#"[{"host":"a.example.com","headers":{"X-Token":"one","X-Keep":"k"}},
            {"host":"*.example.com","headers":{"x-token":"two"}}]"#,
        "a.example.com",
    );
    assert_eq!(headers["x-token"], "two");
    assert_eq!(headers["x-keep"], "k");
}

#[test]
fn a_star_rule_covers_the_names_under_a_host_and_not_the_host() {
    let rules = r#"[{"host":"*.example.com","headers":{"X-Token":"t"}}]"#;
    assert!(sent_to(rules, "a.example.com").contains_key("x-token"));
    assert!(sent_to(rules, "a.b.example.com").contains_key("x-token"));
    assert!(sent_to(rules, "A.Example.COM.").contains_key("x-token"));
    assert!(sent_to(rules, "example.com").is_empty());
    assert!(sent_to(rules, "badexample.com").is_empty());
    assert!(sent_to(rules, "example.com.evil.net").is_empty());
}

#[test]
fn refuses_what_is_not_a_good_set_and_keeps_the_previous_rules() {
    let session = Session::new();
    set_rules(r#"[{"host":"127.0.0.1","headers":{"X-Token":"kept"}}]"#);
    for (bad, field) in [
        ("not json", "origin.headers"),
        (r#"{"host":"h"}"#, "origin.headers"),
        (r#"[1]"#, "origin.headers[0]"),
        (r#"[{"headers":{"A":"b"}}]"#, "origin.headers[0].host"),
        (
            r#"[{"host":"a b","headers":{"A":"b"}}]"#,
            "origin.headers[0].host",
        ),
        (
            r#"[{"host":"cdn.example.com:8443","headers":{"A":"b"}}]"#,
            "origin.headers[0].host",
        ),
        (
            r#"[{"host":"h","headers":{}}]"#,
            "origin.headers[0].headers",
        ),
        (
            r#"[{"host":"h","headers":{"A":1}}]"#,
            "origin.headers[0].headers",
        ),
        (
            r#"[{"host":"h","headers":{"bad name":"v"}}]"#,
            "origin.headers[0].headers",
        ),
        (
            r#"[{"host":"h","headers":{"A":"line\nbreak"}}]"#,
            "origin.headers[0].headers",
        ),
        (
            r#"[{"host":"h","headers":{"Range":"bytes=0-1"}}]"#,
            "origin.headers[0].headers",
        ),
        (
            r#"[{"host":"h","headers":{"Host":"x"}}]"#,
            "origin.headers[0].headers",
        ),
    ] {
        let answer = set_rules(bad);
        assert_eq!(answer["code"], -7, "{bad}: {answer}");
        assert_eq!(answer["field"], field, "{bad}: {answer}");
    }
    let origin = Upstream::serving(200, b"bytes");
    let (status, _) = Player::get(session.port as u16, &origin.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    assert!(head_has(&origin.head(0), "x-token", "kept"));
}

#[test]
fn an_empty_set_takes_the_rules_away() {
    let session = Session::new();
    set_rules(r#"[{"host":"127.0.0.1","headers":{"X-Token":"t"}}]"#);
    assert_eq!(set_rules("[]")["rules"], 0);
    let origin = Upstream::serving(200, b"bytes");
    let (status, _) = Player::get(session.port as u16, &origin.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    assert!(!origin.head(0).to_ascii_lowercase().contains("x-token"));
}

/// Two origins under two names: `127.0.0.1` answers with a redirect to
/// `localhost`, which answers with the file.
fn redirecting() -> (Upstream, Upstream) {
    let target = Upstream::serving(200, b"bytes");
    let location = format!("Location: http://localhost:{}/seg.ts\r\n", target.port);
    let start = Upstream::new(move |_, stream| common::respond(stream, 302, &location, b""));
    (start, target)
}

#[test]
fn a_header_is_not_sent_to_the_host_of_a_redirect_that_no_rule_names() {
    let session = Session::new();
    set_rules(r#"[{"host":"127.0.0.1","headers":{"X-Api-Key":"secret"}}]"#);
    let (start, target) = redirecting();
    let (status, _) = Player::get(session.port as u16, &start.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    assert!(head_has(&start.head(0), "x-api-key", "secret"));
    assert_eq!(target.requests(), 1);
    let head = target.head(0).to_ascii_lowercase();
    assert!(!head.contains("x-api-key"), "{head}");
}

#[test]
fn a_redirect_to_a_host_a_rule_names_gets_the_headers_of_that_rule() {
    let session = Session::new();
    set_rules(
        r#"[{"host":"127.0.0.1","headers":{"X-Api-Key":"first"}},
            {"host":"localhost","headers":{"X-Api-Key":"second"}}]"#,
    );
    let (start, target) = redirecting();
    let (status, _) = Player::get(session.port as u16, &start.url("/seg.ts")).whole();
    assert_eq!(status, 200);
    assert!(head_has(&start.head(0), "x-api-key", "first"));
    assert!(head_has(&target.head(0), "x-api-key", "second"));
}
