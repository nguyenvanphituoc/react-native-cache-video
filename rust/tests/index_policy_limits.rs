//! The index's limits and what is in use: the count and size limits, and the
//! entries a player or a download keeps from eviction.

mod common;

use std::sync::Arc;

use common::Folder;
use rncv_core::index::{Index, NewFile, PolicyKind};
use serde_json::Value;

const MIB: u64 = 1024 * 1024;

struct Rig {
    folder: Folder,
    index: Arc<Index>,
}

fn file_of(key: &str) -> String {
    format!("react-native-cache-video-{key}.ts")
}

fn rig(kind: PolicyKind, capacity: f64) -> Rig {
    let folder = Folder::new();
    let index = Index::start(&folder.0, kind, capacity).unwrap().index;
    Rig { folder, index }
}

impl Rig {
    /// A video of one file of `bytes`: the file is written, then registered.
    fn add(&self, key: &str, bytes: usize) -> usize {
        let name = file_of(key);
        self.folder.write(&name, bytes);
        self.index.register(
            key,
            &[NewFile {
                name: &name,
                bytes: bytes as u64,
                total: None,
            }],
        )
    }

    /// `add` and two reads: it ends up used more than a fresh one.
    fn used(&self, key: &str, bytes: usize) {
        assert_eq!(self.add(key, bytes), 1);
        self.index.access(key);
        self.index.access(key);
    }

    fn keys(&self) -> Vec<String> {
        let mut keys = self.index.keys();
        keys.sort();
        keys
    }

    /// The owners of the `evicted` reports since the last call, in order.
    fn evicted(&self) -> Vec<String> {
        self.index
            .take_reports()
            .iter()
            .filter_map(|report| {
                let json: Value = serde_json::from_str(report).unwrap();
                (json["kind"] == "evicted").then(|| json["owner"].as_str().unwrap().to_string())
            })
            .collect()
    }
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

// ---- REQ-2: the limits ---------------------------------------------------------

#[test]
fn a_third_video_evicts_the_least_used_and_its_files_go_from_disk() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.used("a", 10);
    rig.add("b", 10);
    rig.index.access("b");
    rig.used("a", 10);

    rig.add("c", 10);

    assert_eq!(rig.keys(), strings(&["a", "c"]));
    assert!(!rig.folder.exists(&file_of("b")));
    assert!(rig.folder.exists(&file_of("a")));
}

#[test]
fn the_size_limit_holds_after_each_add_and_exactly_the_limit_is_kept() {
    let limit = MIB as usize;
    let rig = rig(PolicyKind::LfuSize, MIB as f64);
    for key in ["a", "b", "c"] {
        rig.add(key, 400 * 1024);
        assert!(total(&rig) <= MIB, "after {key}");
    }
    assert_eq!(rig.keys(), strings(&["b", "c"]));

    let rig = self::rig(PolicyKind::LfuSize, MIB as f64);
    rig.add("a", limit / 4);
    rig.add("b", limit / 4);
    rig.add("c", limit / 2);
    assert_eq!(total(&rig), MIB);
    assert_eq!(
        rig.keys(),
        strings(&["a", "b", "c"]),
        "exactly the limit stays"
    );

    rig.add("d", 1);
    assert!(total(&rig) <= MIB, "one byte more evicts");
    assert!(!rig.folder.exists(&file_of("a")));
}

fn total(rig: &Rig) -> u64 {
    let status: Value = serde_json::from_str(&rig.index.status()).unwrap();
    status["bytes"].as_u64().unwrap()
}

#[test]
fn a_bad_limit_is_refused_with_a_stable_code_and_the_old_limit_stays() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    for bad in [0.0, -1.0, 1.5, f64::NAN, f64::INFINITY] {
        let error = rig.index.set_limit(bad).unwrap_err();
        assert_eq!(error.name(), "bad-limit", "{bad}");
        assert_eq!(error.code(), -4);
    }
    assert!(Index::start(&rig.folder.0, PolicyKind::Lfu, 0.0).is_err());
    assert!(Index::start(&rig.folder.0, PolicyKind::LfuSize, 0.0).is_err());

    // the capacity of 2 still holds
    for key in ["a", "b", "c"] {
        rig.add(key, 1);
    }
    assert_eq!(rig.keys().len(), 2);
}

#[test]
fn eviction_runs_inside_the_core_and_the_report_waits_for_the_next_poll() {
    let rig = rig(PolicyKind::Lfu, 1.0);
    rig.add("a", 3);
    rig.add("b", 4);

    // nobody polled, and no call came from JavaScript after the add
    let reports = rig.index.take_reports();
    assert_eq!(reports.len(), 1);
    let report: Value = serde_json::from_str(&reports[0]).unwrap();
    assert_eq!(report["kind"], "evicted");
    assert_eq!(report["owner"], "a");
    assert_eq!(report["files"], serde_json::json!([file_of("a")]));
    assert_eq!(report["bytes"], 3);
    assert!(rig.index.take_reports().is_empty(), "taken once");
}

#[test]
fn an_entry_in_use_keeps_the_total_over_the_limit_until_it_is_free() {
    let rig = rig(PolicyKind::Lfu, 1.0);
    rig.add("a", 5);
    let held = rig.index.hold("a");

    rig.add("b", 5);
    assert_eq!(rig.keys(), strings(&["a", "b"]), "over, and no error");
    assert!(rig.evicted().is_empty());

    drop(held);
    assert_eq!(rig.keys().len(), 1, "evicted once it is free");
    assert_eq!(rig.evicted(), strings(&["a"]));
    assert!(!rig.folder.exists(&file_of("a")));
}

// ---- REQ-5: in use -------------------------------------------------------------

#[test]
fn a_playing_video_and_all_its_files_stay() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.folder.write("react-native-cache-video-a1.ts", 5);
    rig.folder.write("react-native-cache-video-a2.ts", 5);
    rig.index.register(
        "a",
        &[
            NewFile {
                name: "react-native-cache-video-a1.ts",
                bytes: 5,
                total: None,
            },
            NewFile {
                name: "react-native-cache-video-a2.ts",
                bytes: 5,
                total: None,
            },
        ],
    );
    rig.add("b", 5);
    let player = rig.index.hold("a");

    rig.add("c", 5);

    assert_eq!(rig.keys(), strings(&["a", "c"]));
    assert!(rig.folder.exists("react-native-cache-video-a1.ts"));
    assert!(rig.folder.exists("react-native-cache-video-a2.ts"));
    drop(player);
}

#[test]
fn a_request_that_ended_frees_the_video_and_a_second_player_protects_it_again() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.add("a", 5);
    rig.add("b", 5);
    drop(rig.index.hold("a"));

    rig.add("c", 5);
    assert_eq!(rig.evicted(), strings(&["a"]), "free after the end");

    let rig = self::rig(PolicyKind::Lfu, 2.0);
    rig.add("a", 5);
    rig.add("b", 5);
    drop(rig.index.hold("a"));
    let second = rig.index.hold("a");
    rig.add("c", 5);
    assert_eq!(
        rig.evicted(),
        strings(&["b"]),
        "protected the moment it opens"
    );
    drop(second);
}

#[test]
fn a_download_in_progress_is_not_evicted() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.add("a", 5);
    rig.add("b", 5);
    // the part file of a download of a's file, as the core names it
    rig.folder
        .write(&format!("{}.7.core.part", file_of("a")), 3);

    rig.add("c", 5);

    assert_eq!(rig.keys(), strings(&["a", "c"]));
    assert!(rig.folder.exists(&file_of("a")));
}

#[test]
fn a_download_marked_by_the_bridge_is_not_evicted_until_released() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.add("a", 5);
    rig.add("b", 5);
    rig.index.mark("a");
    rig.index.mark("a");

    rig.add("c", 5);
    assert_eq!(rig.keys(), strings(&["a", "c"]));

    rig.index.release("a");
    rig.add("d", 5);
    assert!(
        rig.keys().contains(&"a".to_string()),
        "marked twice, released once"
    );

    rig.index.release("a");
    assert_eq!(rig.evicted(), strings(&["b", "c"]));
}

#[test]
fn a_player_that_never_closes_protects_the_video_only_while_it_exists() {
    let rig = rig(PolicyKind::Lfu, 1.0);
    rig.add("a", 5);
    let connection = rig.index.hold("a");
    for i in 0..5 {
        rig.add(&format!("k{i}"), 5);
        assert!(rig.keys().contains(&"a".to_string()), "round {i}");
    }
    drop(connection);
    assert_eq!(rig.keys().len(), 1, "the connection dropped: it is free");
}
