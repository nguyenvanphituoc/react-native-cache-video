//! Key rules given as JSON and `explainKey`. The rules are the core's own, one set
//! for the app, so every test takes one lock and leaves no rules behind. The calls
//! are the C entry points the iOS module uses.

mod common;

use std::ffi::{c_char, CStr, CString};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::{Folder, Player, Upstream};
use rncv_core::cache_name::file_name_with;
use rncv_core::ios::{
    rncv_core_explain_key, rncv_core_free, rncv_core_key_rules, rncv_core_serve, rncv_core_stop,
};
use rncv_core::keyrules::MAX_PATTERN;
use serde_json::Value;

/// `DEFAULT_DENYLIST_PARAMS` of the library, one name per line.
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
    folder: Folder,
    port: i32,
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
            folder,
            port,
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

/// The key of `address` with no rules at all.
fn plain(address: &str) -> String {
    file_name_with(address, &denylist(), None).unwrap().0
}

fn key_of(explained: &Value) -> &str {
    explained["key"].as_str().unwrap()
}

#[test]
fn drops_the_named_parameters_and_explains_the_rule() {
    let session = Session::new();
    let set = set_rules(r#"[{"rule":"dropParams","params":["token","sig"]}]"#);
    assert_eq!(set["code"], 0);
    assert_eq!(set["rules"], 1);
    let explained = explain("https://h/v.m3u8?id=1&token=a&sig=b");
    assert_eq!(explained["code"], 0, "{explained}");
    assert_eq!(key_of(&explained), plain("https://h/v.m3u8?id=1"));
    assert!(explained["rule"].as_str().unwrap().contains("dropParams"));
    assert_eq!(explained["applied"][0]["index"], 0);
    // The key the server files the download under is the explained one.
    let origin = Upstream::serving(200, b"bytes");
    let address = origin.url("/seg.ts?id=1&sig=b");
    let (status, _) = Player::get(session.port as u16, &address).whole();
    assert_eq!(status, 200);
    let names = session.folder.names();
    assert!(
        names.contains(&format!(
            "react-native-cache-video-{}",
            key_of(&explain(&address))
        )),
        "{names:?}"
    );
    assert_eq!(
        key_of(&explain(&address)),
        plain(&origin.url("/seg.ts?id=1"))
    );
}

#[test]
fn names_no_rule_for_a_url_the_rules_leave_alone() {
    let _session = Session::new();
    set_rules(r#"[{"rule":"dropParams","params":["nothing"]}]"#);
    let explained = explain("https://h/v.m3u8?id=1");
    assert_eq!(explained["rule"], Value::Null);
    assert_eq!(explained["applied"], serde_json::json!([]));
    assert_eq!(key_of(&explained), plain("https://h/v.m3u8?id=1"));
}

#[test]
fn keeps_only_the_named_parameters_and_applies_rules_in_order() {
    let _session = Session::new();
    set_rules(r#"[{"rule":"keepParams","params":["id"]}]"#);
    // No `id`: the key of the address without a query.
    assert_eq!(
        key_of(&explain("https://h/v.m3u8?other=1")),
        plain("https://h/v.m3u8")
    );
    assert_eq!(
        key_of(&explain("https://h/v.m3u8?id=1&other=1")),
        plain("https://h/v.m3u8?id=1")
    );

    // The second rule sees what the first made.
    let order = r#"[{"rule":"replacePathPart","pattern":"a-*","with":"b"},
                    {"rule":"replacePathPart","pattern":"b","with":"c"}]"#;
    assert_eq!(set_rules(order)["rules"], 2);
    let explained = explain("https://h/a-1/v.m3u8");
    assert_eq!(key_of(&explained), plain("https://h/c/v.m3u8"));
    assert_eq!(explained["applied"].as_array().unwrap().len(), 2);
    // In the other order only the second rule finds its part.
    set_rules(
        r#"[{"rule":"replacePathPart","pattern":"b","with":"c"},
            {"rule":"replacePathPart","pattern":"a-*","with":"b"}]"#,
    );
    assert_eq!(
        key_of(&explain("https://h/a-1/v.m3u8")),
        plain("https://h/b/v.m3u8")
    );
}

#[test]
fn drops_and_keeps_hosts() {
    let _session = Session::new();
    set_rules(r#"[{"rule":"dropHost","hosts":["cdn1.example.com"]}]"#);
    let one = explain("https://cdn1.example.com/v/seg.ts");
    assert_ne!(key_of(&one), plain("https://cdn1.example.com/v/seg.ts"));
    assert_eq!(one["applied"][0]["index"], 0);
    // Hosts are compared in lower case.
    assert_eq!(
        explain("https://CDN1.example.com/v/seg.ts")["applied"][0]["index"],
        0
    );
    assert_eq!(
        key_of(&explain("https://cdn2.example.com/v/seg.ts")),
        plain("https://cdn2.example.com/v/seg.ts")
    );
    // Without a list every host goes, so two hosts share one key.
    set_rules(r#"[{"rule":"dropHost"}]"#);
    assert_eq!(
        key_of(&explain("https://a.example.com/v/seg.ts")),
        key_of(&explain("https://b.example.com/v/seg.ts"))
    );
    // Only the listed host stays in the key.
    set_rules(r#"[{"rule":"keepHost","hosts":["a.example.com"]}]"#);
    assert_eq!(
        key_of(&explain("https://a.example.com/v/seg.ts")),
        plain("https://a.example.com/v/seg.ts")
    );
    assert_eq!(
        key_of(&explain("https://b.example.com/v/seg.ts")),
        key_of(&explain("https://c.example.com/v/seg.ts"))
    );
}

#[test]
fn accepts_a_pattern_at_its_limit_and_refuses_one_character_over() {
    let _session = Session::new();
    let rule = |pattern: &str| {
        format!(r#"[{{"rule":"replacePathPart","pattern":"{pattern}","with":"x"}}]"#)
    };
    let at_limit = "a".repeat(MAX_PATTERN);
    assert_eq!(set_rules(&rule(&at_limit))["code"], 0);
    let over = "a".repeat(MAX_PATTERN + 1);
    let refused = set_rules(&rule(&over));
    assert_eq!(refused["code"], -7);
    assert_eq!(refused["field"], "keyRules[0].pattern");
    assert_eq!(refused["rule"], "replacePathPart");
    // The refused set left the one at the limit in force.
    let explained = explain(&format!("https://h/{at_limit}/v.m3u8"));
    assert_eq!(key_of(&explained), plain("https://h/x/v.m3u8"));
}

#[test]
fn a_pattern_has_no_way_to_run_without_end() {
    let _session = Session::new();
    let started = std::time::Instant::now();
    // Wildcards in a long run meet a text that cannot match.
    let stars = "a*".repeat(31) + "b";
    let rule = format!(r#"[{{"rule":"replacePathPart","pattern":"{stars}","with":"x"}}]"#);
    assert_eq!(set_rules(&rule)["code"], 0);
    let segment = "a".repeat(8000);
    explain(&format!("https://h/{segment}/v.m3u8"));
    assert!(started.elapsed().as_secs() < 5, "{:?}", started.elapsed());
    // What a regular expression could do is not part of the language.
    for pattern in ["(a+)+$", "a|b", "[a-z]{1,}", "a+", "\\\\d", "^a", "a$"] {
        let refused = set_rules(&format!(
            r#"[{{"rule":"replacePathPart","pattern":"{pattern}","with":"x"}}]"#
        ));
        assert_eq!(refused["code"], -7, "{pattern}: {refused}");
        assert_eq!(refused["rule"], "replacePathPart");
    }
}

#[test]
fn refuses_a_bad_set_naming_the_rule_and_keeps_the_previous_rules() {
    let _session = Session::new();
    set_rules(r#"[{"rule":"dropParams","params":["v"]}]"#);
    let refused = [
        ("{}", "keyRules", ""),
        ("null", "keyRules", ""),
        ("not json", "keyRules", ""),
        ("[1]", "keyRules[0]", ""),
        (
            r#"[{"rule":"dropParams","params":["v"]},{"rule":"teleport"}]"#,
            "keyRules[1].rule",
            "teleport",
        ),
        (
            r#"[{"rule":"dropParams"}]"#,
            "keyRules[0].params",
            "dropParams",
        ),
        (
            r#"[{"rule":"dropParams","params":"v"}]"#,
            "keyRules[0].params",
            "dropParams",
        ),
        (
            r#"[{"rule":"keepHost","hosts":[]}]"#,
            "keyRules[0].hosts",
            "keepHost",
        ),
        (
            r#"[{"rule":"replacePathPart","pattern":"a","with":"b/c"}]"#,
            "keyRules[0].with",
            "replacePathPart",
        ),
        (
            r#"[{"rule":"replacePathPart","pattern":"","with":"b"}]"#,
            "keyRules[0].pattern",
            "replacePathPart",
        ),
    ];
    for (json, field, rule) in refused {
        let answer = set_rules(json);
        assert_eq!(answer["code"], -7, "{json}: {answer}");
        assert_eq!(answer["error"], "bad-config");
        assert_eq!(answer["field"], field, "{json}");
        assert_eq!(answer["rule"], rule, "{json}");
        assert!(!answer["reason"].as_str().unwrap().is_empty());
        // The rule from before still shapes the keys.
        assert_eq!(
            key_of(&explain("https://h/v.m3u8?v=1")),
            plain("https://h/v.m3u8"),
            "{json}"
        );
    }
}
