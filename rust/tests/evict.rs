//! Eviction by the developer's policy: a request with candidates, victims
//! applied after they are checked, and the built-in policy when no valid answer
//! comes in time.

mod common;

use std::ffi::{CStr, CString};
use std::time::{Duration, Instant};

use common::{eventually, Folder};
use rncv_core::index::{Index, IndexError, NewFile, PolicyKind, Reply};
use rncv_core::Journal;
use serde_json::{json, Value};

/// A poll empties the core's one log ring: the tests that poll or read it wait
/// for each other.
static RING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Long enough that no fallback runs in a test that does not want one.
const LONG: f64 = 20_000.0;

fn file_of(key: &str) -> String {
    format!("react-native-cache-video-{key}.ts")
}

fn add(folder: &Folder, index: &Index, key: &str, bytes: usize) {
    let name = file_of(key);
    folder.write(&name, bytes);
    let file = NewFile {
        name: &name,
        bytes: bytes as u64,
        total: None,
    };
    assert_eq!(index.register(key, &[file]), 1);
}

/// An index of at most `videos` videos whose victims the developer picks.
fn counting(folder: &Folder, videos: f64, timeout: f64) -> std::sync::Arc<Index> {
    let started = Index::start(&folder.0, PolicyKind::Lfu, videos).unwrap();
    started.index.set_eviction_timeout(timeout).unwrap();
    started.index
}

fn request(index: &Index) -> Value {
    serde_json::from_str(&index.take_eviction_request().expect("a request")).unwrap()
}

fn id_of(request: &Value) -> u64 {
    request["id"].as_u64().unwrap()
}

fn keys(request: &Value) -> Vec<String> {
    request["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .map(|candidate| candidate["key"].as_str().unwrap().to_string())
        .collect()
}

fn kinds(index: &Index, kind: &str) -> Vec<Value> {
    index
        .take_reports()
        .iter()
        .map(|report| serde_json::from_str::<Value>(report).unwrap())
        .filter(|report| report["kind"] == kind)
        .collect()
}

fn sorted(index: &Index) -> Vec<String> {
    let mut keys = index.keys();
    keys.sort();
    keys
}

#[test]
fn the_victim_the_developer_names_is_deleted_and_reported() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }

    let asked = request(&index);
    // the oldest first, and never the video just added
    assert_eq!(keys(&asked), ["a", "b"]);
    assert_eq!(asked["candidates"][0]["size"], 4);
    assert!(asked["candidates"][0]["lastAccess"].as_u64().unwrap() > 0);
    assert!(
        folder.exists(&file_of("b")),
        "nothing goes before the answer"
    );

    let outcome = index.reply_eviction(id_of(&asked), r#"["b"]"#);

    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 1,
            skipped: 0
        }
    );
    assert!(!folder.exists(&file_of("b")));
    assert_eq!(sorted(&index), ["a", "c"]);
    let evicted = kinds(&index, "evicted");
    assert_eq!(evicted.len(), 1);
    assert_eq!(evicted[0]["owner"], "b");
}

#[test]
fn an_empty_answer_leaves_the_cache_over_and_the_next_write_asks_again() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let first = request(&index);

    let outcome = index.reply_eviction(id_of(&first), "[]");

    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 0,
            skipped: 0
        }
    );
    assert_eq!(
        sorted(&index),
        ["a", "b", "c"],
        "over the limit, as answered"
    );
    assert!(index.take_eviction_request().is_none(), "not asked at once");

    add(&folder, &index, "d", 4);
    let second = request(&index);
    assert_ne!(id_of(&first), id_of(&second));
    assert_eq!(keys(&second), ["a", "b", "c"]);
}

#[test]
fn naming_every_candidate_applies_all_but_the_one_that_may_not_go() {
    let folder = Folder::new();
    let index = counting(&folder, 1.0, LONG);
    // `b` is being served while the request goes out: not a candidate, but
    // known to it.
    index.mark("b");
    for key in ["a", "b"] {
        add(&folder, &index, key, 4);
    }
    let asked = request(&index);
    assert_eq!(keys(&asked), ["a"]);
    assert!(asked["protected"].as_array().unwrap().contains(&json!("b")));

    // names a candidate and the video in use (which is also the one just added)
    let outcome = index.reply_eviction(id_of(&asked), r#"["a","b"]"#);

    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 1,
            skipped: 1
        }
    );
    assert_eq!(sorted(&index), ["b"]);
    assert!(folder.exists(&file_of("b")));
    assert!(!folder.exists(&file_of("a")));
}

#[test]
fn an_answer_that_is_not_valid_deletes_nothing_and_is_logged() {
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let asked = request(&index);
    let id = id_of(&asked);
    rncv_core::log::configure("info", 1000.0).unwrap();

    let wrong = id + 1_000_000;
    let outcomes = [
        index.reply_eviction(id, r#"["zzz"]"#),
        index.reply_eviction(id, r#"["a","a"]"#),
        index.reply_eviction(id, r#"{"key":"a"}"#),
        index.reply_eviction(id, r#"[1]"#),
        index.reply_eviction(id, "not json"),
        index.reply_eviction(wrong, r#"["a"]"#),
    ];

    assert_eq!(
        outcomes,
        [
            Reply::Rejected("unknown-key"),
            Reply::Rejected("duplicate-key"),
            Reply::Rejected("not-a-list"),
            Reply::Rejected("not-a-key"),
            Reply::Rejected("not-a-list"),
            Reply::Dropped("unknown-request"),
        ]
    );
    assert_eq!(sorted(&index), ["a", "b", "c"]);
    for key in ["a", "b", "c"] {
        assert!(folder.exists(&file_of(key)));
    }
    let (events, _) = rncv_core::log::take_events();
    let named = |event: &str| {
        events
            .iter()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .filter(|line| line["event"] == event && line["requestId"] == id)
            .count()
    };
    assert_eq!(named("eviction_reply_rejected"), 5);
    let dropped = events.iter().any(|line| {
        let line: Value = serde_json::from_str(line).unwrap();
        line["event"] == "eviction_reply_dropped" && line["requestId"] == wrong
    });
    assert!(dropped, "the wrong request id is reported");
    // the request still waits, and a good answer is still taken
    assert_eq!(
        index.reply_eviction(id, r#"["a"]"#),
        Reply::Applied {
            evicted: 1,
            skipped: 0
        }
    );
    rncv_core::log::configure("off", 256.0).unwrap();
}

#[test]
fn a_video_played_when_the_answer_comes_is_kept_and_no_other_is_taken() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let asked = request(&index);
    index.mark("b");

    let outcome = index.reply_eviction(id_of(&asked), r#"["b"]"#);

    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 0,
            skipped: 1
        }
    );
    assert_eq!(sorted(&index), ["a", "b", "c"]);
    assert!(index.take_eviction_request().is_none(), "no new request");
}

#[test]
fn an_answer_after_the_fallback_is_dropped_and_nothing_is_deleted_twice() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, 200.0);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let asked = request(&index);
    eventually("the fallback", || index.keys().len() == 2);
    let before = sorted(&index);
    let evicted = kinds(&index, "evicted").len();

    let outcome = index.reply_eviction(id_of(&asked), r#"["b","c"]"#);

    assert_eq!(outcome, Reply::Dropped("late"));
    assert_eq!(sorted(&index), before);
    assert_eq!(evicted, 1);
    assert!(kinds(&index, "evicted").is_empty(), "no second deletion");
    // an answer for a request that never was is told apart
    assert_eq!(
        index.reply_eviction(id_of(&asked) + 1_000_000, "[]"),
        Reply::Dropped("unknown-request")
    );
}

#[test]
fn without_an_answer_the_built_in_policy_holds_the_limit_and_names_the_request() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, 300.0);
    for key in ["a", "b", "c", "d"] {
        add(&folder, &index, key, 4);
    }
    let asked = request(&index);
    assert_eq!(sorted(&index).len(), 4, "the developer has the time first");

    eventually("the fallback", || index.keys().len() == 2);

    assert_eq!(sorted(&index), ["c", "d"]);
    assert!(!folder.exists(&file_of("a")));
    let reports: Vec<Value> = index
        .take_reports()
        .iter()
        .map(|report| serde_json::from_str(report).unwrap())
        .collect();
    let fallback: Vec<&Value> = reports
        .iter()
        .filter(|report| report["kind"] == "policy_fallback")
        .collect();
    assert_eq!(fallback.len(), 1);
    assert_eq!(fallback[0]["requestId"], id_of(&asked));
    assert_eq!(fallback[0]["evicted"].as_array().unwrap().len(), 2);
}

#[test]
fn an_answer_ten_milliseconds_before_the_timeout_counts_and_after_it_does_not() {
    const TIMEOUT: u64 = 400;
    let folder = Folder::new();
    let index = counting(&folder, 2.0, TIMEOUT as f64);
    for key in ["a", "b"] {
        add(&folder, &index, key, 4);
    }

    add(&folder, &index, "c", 4);
    let started = Instant::now();
    let first = request(&index);
    std::thread::sleep(Duration::from_millis(TIMEOUT - 10).saturating_sub(started.elapsed()));
    let outcome = index.reply_eviction(id_of(&first), r#"["b"]"#);
    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 1,
            skipped: 0
        }
    );
    std::thread::sleep(Duration::from_millis(TIMEOUT));
    assert!(
        kinds(&index, "policy_fallback").is_empty(),
        "no fallback ran for an answered request"
    );

    add(&folder, &index, "d", 4);
    let started = Instant::now();
    let second = request(&index);
    std::thread::sleep(Duration::from_millis(TIMEOUT + 10).saturating_sub(started.elapsed()));
    let outcome = index.reply_eviction(id_of(&second), "[]");
    assert_eq!(outcome, Reply::Dropped("late"));
    assert_eq!(kinds(&index, "policy_fallback").len(), 1);
}

#[test]
fn a_timeout_that_is_not_a_whole_number_in_range_is_refused_naming_the_field() {
    let folder = Folder::new();
    let started = Index::start(&folder.0, PolicyKind::Lfu, 2.0).unwrap();
    for bad in [0.0, -5.0, 60_001.0, 1.5, f64::NAN, f64::INFINITY] {
        let refused = started.index.set_eviction_timeout(bad);
        assert_eq!(refused, Err(IndexError::BadTimeout), "{bad}");
    }
    assert_eq!(IndexError::BadTimeout.field(), Some("evictionTimeoutMs"));
    assert_eq!(started.index.set_eviction_timeout(2000.0), Ok(()));
    assert_eq!(started.index.set_eviction_timeout(60_000.0), Ok(()));
    assert_eq!(started.index.set_eviction_timeout(1.0), Ok(()));
}

#[test]
fn three_writes_in_a_row_ask_once_and_the_limit_holds_when_it_resolves() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, 400.0);
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let first = request(&index);
    for key in ["d", "e", "f"] {
        add(&folder, &index, key, 4);
    }

    assert!(index.take_eviction_request().is_none(), "one at a time");
    eventually("the limit to hold", || index.keys().len() == 2);

    let fallback = kinds(&index, "policy_fallback");
    assert_eq!(fallback.len(), 1);
    assert_eq!(fallback[0]["requestId"], id_of(&first));
    // the video just added when the request went out is spared by it
    assert_eq!(sorted(&index), ["c", "f"]);
}

#[test]
fn a_file_already_gone_is_reported_and_the_fallback_goes_on() {
    let folder = Folder::new();
    let started = Index::start(&folder.0, PolicyKind::LfuSize, 250.0).unwrap();
    let index = started.index;
    index.set_eviction_timeout(300.0).unwrap();
    for key in ["a", "b", "c", "d"] {
        add(&folder, &index, key, 100);
    }
    let asked = request(&index);
    assert_eq!(keys(&asked), ["a", "b"]);
    std::fs::remove_file(folder.0.join(file_of("a"))).unwrap();

    eventually("the fallback", || index.keys().len() == 2);

    assert_eq!(sorted(&index), ["c", "d"]);
    assert!(!folder.exists(&file_of("b")));
    let reports: Vec<Value> = index
        .take_reports()
        .iter()
        .map(|report| serde_json::from_str(report).unwrap())
        .collect();
    let missing: Vec<&Value> = reports
        .iter()
        .filter(|report| report["kind"] == "file_missing")
        .collect();
    assert_eq!(missing.len(), 1);
    assert_eq!(missing[0]["file"], file_of("a"));
}

#[test]
fn the_poll_answer_carries_the_request_once() {
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let folder = Folder::new();
    let index = counting(&folder, 1.0, LONG);
    let journal = Journal::default();
    journal.attach(Some(std::sync::Arc::clone(&index)));
    add(&folder, &index, "a", 4);
    add(&folder, &index, "b", 4);

    let first: Value = serde_json::from_str(&journal.take(1)).unwrap();
    let second: Value = serde_json::from_str(&journal.take(1)).unwrap();

    assert_eq!(first["evictionRequest"]["candidates"][0]["key"], "a");
    assert!(second.get("evictionRequest").is_none());
}

#[test]
fn the_c_calls_name_the_field_and_answer_a_reply() {
    use rncv_core::ios::{
        rncv_core_eviction_reply, rncv_core_eviction_start, rncv_core_eviction_stop,
        rncv_core_free, rncv_core_index_start, rncv_core_index_stop,
    };
    let owned = |pointer: *mut std::ffi::c_char| {
        assert!(!pointer.is_null());
        // SAFETY: a string the core just returned, freed once.
        unsafe {
            let text = CStr::from_ptr(pointer).to_str().unwrap().to_string();
            rncv_core_free(pointer);
            serde_json::from_str::<Value>(&text).unwrap()
        }
    };
    assert_eq!(owned(rncv_core_eviction_start(2000.0))["code"], -3);

    let folder = Folder::new();
    let path = CString::new(folder.0.to_str().unwrap()).unwrap();
    // SAFETY: a NUL-terminated string that outlives the call.
    let started = owned(unsafe { rncv_core_index_start(path.as_ptr(), 1, 2.0, 1) });
    assert_eq!(started["code"], 0);

    for bad in [0.0, -1.0, 60_001.0] {
        let refused = owned(rncv_core_eviction_start(bad));
        assert_eq!(refused["code"], -6);
        assert_eq!(refused["field"], "evictionTimeoutMs");
    }
    assert_eq!(owned(rncv_core_eviction_start(2000.0))["code"], 0);

    let victims = CString::new("[]").unwrap();
    // SAFETY: a NUL-terminated string that outlives the call.
    let dropped = owned(unsafe { rncv_core_eviction_reply(424_242.0, victims.as_ptr()) });
    assert_eq!(dropped["code"], -8);
    assert_eq!(dropped["reason"], "unknown-request");
    // SAFETY: a null pointer is refused, not read.
    let none = unsafe { rncv_core_eviction_reply(1.0, std::ptr::null()) };
    assert!(none.is_null());
    assert_eq!(
        owned(unsafe { rncv_core_eviction_reply(f64::NAN, victims.as_ptr()) })["code"],
        -1
    );

    rncv_core_eviction_stop();
    rncv_core_index_stop();
}

/// A round trip in the core, with a poll that comes every 100 ms: the time from
/// the write that goes over the limit to the end of the answer.
#[test]
fn a_round_trip_with_a_simulated_poll_is_far_inside_the_timeout() {
    let _ring = RING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let folder = Folder::new();
    let index = counting(&folder, 1.0, 2000.0);
    let journal = Journal::default();
    journal.attach(Some(std::sync::Arc::clone(&index)));
    add(&folder, &index, "a", 4);

    let started = Instant::now();
    add(&folder, &index, "b", 4);
    let asked = loop {
        let polled: Value = serde_json::from_str(&journal.take(1)).unwrap();
        if let Some(asked) = polled.get("evictionRequest") {
            break asked.clone();
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    let outcome = index.reply_eviction(id_of(&asked), r#"["a"]"#);
    let took = started.elapsed();

    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 1,
            skipped: 0
        }
    );
    assert!(took < Duration::from_millis(1000), "{took:?}");
    println!("round trip with a 100 ms poll: {took:?}");
}

/// An index of at most `videos` videos with the built-in policy alone.
fn builtin(folder: &Folder, videos: f64) -> std::sync::Arc<Index> {
    Index::start(&folder.0, PolicyKind::Lfu, videos)
        .unwrap()
        .index
}

#[test]
fn a_protected_video_is_never_a_candidate_and_is_not_deleted_by_a_reply() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    assert_eq!(index.set_protected(r#"["a"]"#), Ok(1));
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }

    let asked = request(&index);

    assert_eq!(
        keys(&asked),
        ["b"],
        "the oldest is protected, so it is left out"
    );
    assert!(asked["protected"]
        .as_array()
        .unwrap()
        .iter()
        .any(|key| key == "a"));
    // a reply that names it anyway is skipped, and the other one goes
    let outcome = index.reply_eviction(id_of(&asked), r#"["a","b"]"#);
    assert_eq!(
        outcome,
        Reply::Applied {
            evicted: 1,
            skipped: 1
        }
    );
    assert_eq!(sorted(&index), ["a", "c"]);
    assert!(folder.exists(&file_of("a")));
}

#[test]
fn the_fallback_deletes_others_and_leaves_a_protected_video() {
    let folder = Folder::new();
    let index = counting(&folder, 2.0, 200.0);
    index.set_protected(r#"["a"]"#).unwrap();
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    let _ = request(&index);

    eventually("the fallback", || index.keys().len() == 2);

    assert_eq!(sorted(&index), ["a", "c"]);
    assert!(folder.exists(&file_of("a")));
    assert!(!folder.exists(&file_of("b")));
}

#[test]
fn the_built_in_policy_leaves_a_protected_video() {
    let folder = Folder::new();
    let index = builtin(&folder, 2.0);
    index.set_protected(r#"["a"]"#).unwrap();
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }

    assert_eq!(sorted(&index), ["a", "c"]);
    assert!(folder.exists(&file_of("a")));
}

#[test]
fn with_every_key_protected_nothing_is_evicted_and_a_log_event_says_so() {
    let _ring = RING.lock().unwrap_or_else(|e| e.into_inner());
    let folder = Folder::new();
    let index = counting(&folder, 2.0, LONG);
    rncv_core::log::configure("info", 1000.0).unwrap();
    let _ = rncv_core::log::take_events();
    index.set_protected(r#"["a","b","c"]"#).unwrap();

    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }

    assert_eq!(sorted(&index), ["a", "b", "c"], "over the limit, as asked");
    assert!(
        index.take_eviction_request().is_none(),
        "nothing to ask about"
    );
    for key in ["a", "b", "c"] {
        assert!(folder.exists(&file_of(key)));
    }
    let (events, _) = rncv_core::log::take_events();
    let said = events.iter().any(|line| {
        let line: Value = serde_json::from_str(line).unwrap();
        line["event"] == "eviction_all_protected"
    });
    assert!(said, "{events:?}");
    rncv_core::log::configure("off", 256.0).unwrap();
}

#[test]
fn a_protected_key_that_is_not_cached_is_ignored() {
    let folder = Folder::new();
    let index = builtin(&folder, 2.0);

    assert_eq!(index.set_protected(r#"["nothing-here"]"#), Ok(1));
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }

    assert_eq!(sorted(&index), ["b", "c"], "the limit holds as before");
}

#[test]
fn a_new_protect_list_replaces_the_old_one_and_a_bad_one_changes_nothing() {
    let folder = Folder::new();
    let index = builtin(&folder, 2.0);
    index.set_protected(r#"["a"]"#).unwrap();

    for bad in ["not json", r#"{"a":1}"#, "[1]", r#"[""]"#, "null"] {
        assert_eq!(
            index.set_protected(bad),
            Err(IndexError::BadProtect),
            "{bad}"
        );
    }
    let too_many = format!(
        "[{}]",
        (0..10_001)
            .map(|n| format!("\"k{n}\""))
            .collect::<Vec<_>>()
            .join(",")
    );
    assert_eq!(index.set_protected(&too_many), Err(IndexError::BadProtect));
    assert_eq!(IndexError::BadProtect.field(), Some("cache.protect"));

    // the list before is still in force
    for key in ["a", "b", "c"] {
        add(&folder, &index, key, 4);
    }
    assert_eq!(sorted(&index), ["a", "c"]);
    // and a new one takes its place
    assert_eq!(index.set_protected("[]"), Ok(0));
    add(&folder, &index, "d", 4);
    assert!(!folder.exists(&file_of("a")), "a is no longer protected");
}
