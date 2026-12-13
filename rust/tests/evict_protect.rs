//! Eviction by the developer's policy: videos that are protected are never
//! candidates and are never deleted by a reply.

mod common;

use common::{eventually, Folder};
use rncv_core::index::{Index, IndexError, NewFile, PolicyKind, Reply};
use serde_json::Value;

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

fn sorted(index: &Index) -> Vec<String> {
    let mut keys = index.keys();
    keys.sort();
    keys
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
