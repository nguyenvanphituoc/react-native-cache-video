//! Key rules: a download under the old key, `explainKey` on bad input, and the keys
//! with no rules. The rules are the core's own, one set for the app, so every test
//! takes one lock and leaves no rules behind.

mod common;

use std::ffi::{c_char, CStr, CString};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::{Folder, Player, Upstream};
use rncv_core::cache_name::{file_in, file_name, file_name_with};
use rncv_core::ios::{
    rncv_core_explain_key, rncv_core_free, rncv_core_key_rules, rncv_core_serve, rncv_core_stop,
};
use rncv_core::keyrules::KeyRules;
use serde_json::Value;

/// `DEFAULT_DENYLIST_PARAMS` of the library, one name per line.
const FIXTURES: &str = include_str!("../../test-fixtures/cache-names.json");
const DEFAULT_DENYLIST: [&str; 5] = ["Expires", "Signature", "Key-Pair-Id", "Policy", "token"];

static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

fn answer(pointer: *mut c_char) -> Value {
    assert!(!pointer.is_null());
    // SAFETY: the core returns a NUL-terminated string, freed below.
    let text = unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .unwrap()
        .to_string();
    unsafe { rncv_core_free(pointer) };
    serde_json::from_str(&text).unwrap()
}

fn set_rules(json: &str) -> Value {
    let json = CString::new(json).unwrap();
    answer(unsafe { rncv_core_key_rules(json.as_ptr()) })
}

fn explain(address: &str) -> Value {
    let address = CString::new(address).unwrap();
    answer(unsafe { rncv_core_explain_key(address.as_ptr()) })
}

/// A caching server of the core, with the lock and no rules; both are given
/// back when it is dropped.
struct Session {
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

fn denylist() -> Vec<String> {
    DEFAULT_DENYLIST.map(String::from).to_vec()
}

fn key_of(explained: &Value) -> &str {
    explained["key"].as_str().unwrap()
}

#[test]
fn a_download_under_the_old_key_ends_there_and_new_requests_use_the_new_rules() {
    let _session = Session::new();
    let (open, wait) = common::gate();
    let origin = Upstream::new(move |_, stream| {
        common::wait_at(&wait);
        common::respond(stream, 200, "", b"segment");
    });
    let folder = Folder::new();
    let server = common::caching(folder.0.clone());
    let address = origin.url("/seg.ts?v=1");
    let old_rules = KeyRules::from_json(r#"[{"rule":"dropParams","params":["v"]}]"#).unwrap();
    set_rules(r#"[{"rule":"dropParams","params":["v"]}]"#);

    let running = Player::get(server.port(), &address);
    common::eventually("the origin to be asked", || origin.requests() == 1);
    // The rules change while the download waits at the origin.
    assert_eq!(set_rules("[]")["code"], 0);
    open.send(()).unwrap();
    let (status, body) = running.whole();
    assert_eq!((status, body.as_slice()), (200, &b"segment"[..]));

    let old_key = file_name_with(&address, &common::denylist(), Some(&old_rules))
        .unwrap()
        .0;
    let new_key = file_name_with(&address, &common::denylist(), None)
        .unwrap()
        .0;
    assert_ne!(old_key, new_key);
    common::eventually("the file under the old key", || {
        file_in(&folder.0, &old_key).exists()
    });
    assert!(!file_in(&folder.0, &new_key).exists());

    // A new request is filed under the new key, and goes to the origin again.
    open.send(()).unwrap();
    let (status, _) = Player::get(server.port(), &address).whole();
    assert_eq!(status, 200);
    common::eventually("the file under the new key", || {
        file_in(&folder.0, &new_key).exists()
    });
    assert_eq!(origin.requests(), 2);
}

#[test]
fn explains_no_key_for_an_address_that_cannot_be_parsed() {
    let _session = Session::new();
    for address in [
        "",
        "not a url",
        "ftp://h/v.ts",
        "https://h/100%.ts",
        "http://",
    ] {
        let explained = explain(address);
        assert_eq!(explained["code"], -10, "{address}: {explained}");
        assert_eq!(explained["error"], "no-key");
        assert!(explained.get("key").is_none());
    }
}

#[test]
fn explains_nothing_while_no_server_runs() {
    let _lock = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    rncv_core_stop();
    let explained = explain("https://h/v.ts");
    assert_eq!(explained["code"], -2);
}

fn fixtures() -> Vec<(String, String)> {
    let rows: Vec<Value> = serde_json::from_str(FIXTURES).unwrap();
    rows.iter()
        .filter(|row| row.get("denylistParams").is_none() && row["name"].is_string())
        .map(|row| {
            (
                row["url"].as_str().unwrap().to_string(),
                row["name"].as_str().unwrap().to_string(),
            )
        })
        .collect()
}

#[test]
fn with_no_rules_the_keys_are_the_previous_versions_keys() {
    let _session = Session::new();
    let rows = fixtures();
    assert!(rows.len() >= 20);
    for (url, expected) in rows.iter().take(35) {
        assert_eq!(
            file_name(url, &denylist()).as_deref(),
            Some(expected.as_str()),
            "{url}"
        );
        let explained = explain(url);
        assert_eq!(explained["code"], 0, "{url}: {explained}");
        assert_eq!(explained["key"], expected.as_str(), "{url}");
        assert_eq!(explained["rule"], Value::Null, "{url}");
    }
    // An empty set and a set that changes nothing are the same as no set.
    set_rules(r#"[{"rule":"keepHost","hosts":["cdn.example.com"]}]"#);
    set_rules("[]");
    for (url, expected) in &rows {
        assert_eq!(explain(url)["key"], expected.as_str(), "{url}");
    }
}

#[test]
fn keeps_the_previous_keys_for_a_fragment_a_port_an_uppercase_host_and_a_space() {
    let _session = Session::new();
    // A fragment is not part of a key.
    assert_eq!(
        key_of(&explain("https://cdn.example.com/a/seg.ts?x=1#t=5")),
        key_of(&explain("https://cdn.example.com/a/seg.ts?x=1"))
    );
    // The fixture rows of a port, a host in capitals and an encoded space.
    for (url, expected) in [
        ("http://127.0.0.1:8899/ts/index.m3u8", "2F57BD1D.m3u8"),
        ("HTTPS://CDN.Example.COM/A/Seg.TS", "76DFA6B9.TS"),
        (
            "https://cdn.example.com/my%20video/seg%231.ts?x=1",
            "6B800CB.ts",
        ),
        ("https://cdn.example.com:443/a.ts", "2BB7669F.ts"),
    ] {
        assert_eq!(explain(url)["key"], expected, "{url}");
    }
}
