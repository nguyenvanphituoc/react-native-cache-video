//! Eviction by the developer's policy: a request with candidates, and the victims
//! applied after they are checked.

mod common;

use common::{eventually, Folder};
use rncv_core::index::{Index, NewFile, PolicyKind, Reply};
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
