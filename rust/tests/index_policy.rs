//! The core's index decides what is evicted: the sequences of the JavaScript policy
//! tests (`registry-eviction`, `read-eviction`, `eviction-download-guard`) and the code
//! of `src/Provider/MemoryCache*.ts`. The core must pick the same victims.
//!
//! A JavaScript `put` is `add` here (a new key starts at count 0, "not counted
//! yet") and a JavaScript `get` is `access`.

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

// ---- REQ-4.1: the sequences of the JavaScript tests --------------------------

#[test]
fn reading_the_newest_entry_of_a_full_cache_evicts_nothing() {
    let rig = rig(PolicyKind::Lfu, 3.0);
    rig.used("a", 1);
    rig.used("b", 1);
    rig.add("fresh", 1);

    assert!(rig.index.access("fresh"));

    assert_eq!(rig.keys(), strings(&["a", "b", "fresh"]));
    assert!(rig.evicted().is_empty());
}

#[test]
fn an_exactly_full_cache_evicts_nothing_and_a_miss_evicts_nothing() {
    let rig = rig(PolicyKind::Lfu, 3.0);
    for key in ["a", "b", "c"] {
        rig.used(key, 1);
    }
    assert!(!rig.index.access("missing"));

    assert_eq!(rig.keys(), strings(&["a", "b", "c"]));
    assert!(rig.evicted().is_empty());
}

#[test]
fn a_cache_of_one_keeps_its_only_entry() {
    let rig = rig(PolicyKind::Lfu, 1.0);
    rig.add("a", 1);

    assert!(rig.index.access("a"));
    assert!(rig.index.access("a"));
    assert_eq!(rig.keys(), strings(&["a"]));
}

#[test]
fn the_least_used_entry_goes_to_make_room_for_a_new_key() {
    let rig = rig(PolicyKind::Lfu, 3.0);
    rig.used("a", 1);
    rig.used("b", 1);
    rig.add("once", 1);
    rig.index.access("once");

    rig.add("next", 1);

    assert_eq!(rig.keys(), strings(&["a", "b", "next"]));
    assert_eq!(rig.evicted(), strings(&["once"]));
    assert!(!rig.folder.exists(&file_of("once")));
    assert!(rig.folder.exists(&file_of("a")));
}

#[test]
fn a_lowered_limit_trims_in_the_order_of_use_and_keeps_what_is_uncounted() {
    // JavaScript's findVictim looks at counted entries (count above 0) first;
    // an uncounted one is only chosen when nothing is counted.
    let rig = rig(PolicyKind::Lfu, 4.0);
    rig.used("a", 1);
    rig.used("b", 1);
    rig.add("c", 1);
    rig.add("d", 1);

    rig.index.set_limit(2.0).unwrap();

    assert_eq!(rig.evicted(), strings(&["a", "b"]));
    assert_eq!(rig.keys(), strings(&["c", "d"]));
}

#[test]
fn the_cache_never_exceeds_capacity_and_keeps_the_key_just_added() {
    let rig = rig(PolicyKind::Lfu, 3.0);
    for i in 0..20 {
        let key = format!("k{i}");
        rig.add(&key, 1);
        assert!(rig.index.access(&key), "{key}");
        rig.index.access(&format!("k{}", i % 3));
        assert!(rig.keys().len() <= 3);
    }
}

// ---- REQ-4.2: frequency 0, the entry being read, two entries, 10 candidates -

#[test]
fn nothing_counted_evicts_the_oldest_by_access_or_insertion_order() {
    let rig = rig(PolicyKind::Lfu, 2.0);
    rig.add("a", 1);
    rig.add("b", 1);
    rig.add("c", 1);
    assert_eq!(rig.evicted(), strings(&["a"]));

    // a read moves an entry to the end of the order, and counts it
    let rig = self::rig(PolicyKind::Lfu, 3.0);
    for key in ["a", "b", "c"] {
        rig.add(key, 1);
    }
    rig.index.access("a");
    rig.index.set_limit(2.0).unwrap();
    // `a` is the only one counted: counted entries go first, as in JavaScript
    assert_eq!(rig.evicted(), strings(&["a"]));
}

#[test]
fn a_tie_goes_to_the_first_counted_in_the_order_the_counts_were_made() {
    let rig = rig(PolicyKind::Lfu, 3.0);
    rig.used("a", 1);
    rig.used("b", 1);
    rig.used("c", 1);

    rig.add("d", 1);

    assert_eq!(rig.evicted(), strings(&["a"]));
}

#[test]
fn the_entry_being_read_is_never_the_victim_of_its_own_read() {
    // two entries over a capacity of one, the other one held: reading `b`
    // would evict it if the read key were not skipped
    let rig = rig(PolicyKind::Lfu, 1.0);
    rig.add("a", 1);
    let guard = rig.index.hold("a");
    rig.add("b", 1);
    assert_eq!(rig.keys(), strings(&["a", "b"]));

    assert!(rig.index.access("b"));

    assert_eq!(rig.keys(), strings(&["a", "b"]));
    drop(guard);
}

#[test]
fn reading_the_trigger_of_a_size_pass_keeps_it() {
    // read-eviction: "returns the newest entry when reading it finds the budget
    // exceeded"; the budget is tiny, three entries of 10 bytes.
    let rig = rig(PolicyKind::LfuSize, 1.0);
    for key in ["a", "b", "fresh"] {
        rig.add(key, 10);
    }

    assert!(rig.index.access("fresh"));

    assert!(rig.keys().contains(&"fresh".to_string()));
    // stops at two entries, however far over the budget
    assert_eq!(rig.keys().len(), 2);
}

#[test]
fn a_size_pass_stops_at_two_entries() {
    let rig = rig(PolicyKind::LfuSize, 1.0);
    rig.add("a", 5);
    rig.add("b", 5);
    rig.add("c", 5);
    // "stops once cache.size <= 2 — exactly one eviction from 3 entries"
    assert_eq!(rig.evicted(), strings(&["a"]));
    assert_eq!(rig.keys(), strings(&["b", "c"]));
}

#[test]
fn a_size_pass_looks_at_ten_candidates_at_most() {
    let rig = rig(PolicyKind::LfuSize, (100 * MIB) as f64);
    let mut guards = Vec::new();
    for i in 0..12 {
        rig.used(&format!("e{i}"), 10);
    }
    for i in 0..10 {
        guards.push(rig.index.hold(&format!("e{i}")));
    }

    rig.index.set_limit(1.0).unwrap();

    // ten candidates, all held, then the pass ends: e10 and e11 stay
    assert!(rig.evicted().is_empty());
    assert_eq!(rig.keys().len(), 12);
    drop(guards);
}

#[test]
fn a_size_pass_skips_a_held_entry_and_takes_the_next() {
    // TS-INV-02 / TS-ERR-EVICTION_SKIPPED_PINNED
    let rig = rig(PolicyKind::LfuSize, (100 * MIB) as f64);
    rig.add("a", 10);
    rig.add("b", 20);
    rig.add("c", 30);
    for key in ["a", "b", "c"] {
        rig.index.access(key);
    }
    let held = rig.index.hold("a");

    rig.index.set_limit(1.0).unwrap();

    assert_eq!(rig.keys(), strings(&["a", "c"]));
    assert_eq!(rig.evicted(), strings(&["b"]));
    drop(held);
}

// ---- REQ-4.3, REQ-4.4 ----------------------------------------------------------

#[test]
fn the_free_policy_never_evicts() {
    let rig = rig(PolicyKind::Free, 0.0);
    for i in 0..50 {
        rig.add(&format!("k{i}"), 100);
        rig.index.access(&format!("k{i}"));
    }
    assert_eq!(rig.keys().len(), 50);
    assert!(rig.evicted().is_empty());
    assert_eq!(rig.folder.names().len(), 51, "50 files and the index");
}

#[test]
fn counts_survive_a_restart_and_give_the_same_victim() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Lfu, 3.0).unwrap().index;
    for (key, reads) in [("a", 2), ("b", 1), ("c", 2)] {
        let name = file_of(key);
        folder.write(&name, 1);
        index.register(
            key,
            &[NewFile {
                name: &name,
                bytes: 1,
                total: None,
            }],
        );
        for _ in 0..reads {
            index.access(key);
        }
    }
    index.flush();
    drop(index);

    let index = Index::start(&folder.0, PolicyKind::Lfu, 3.0).unwrap().index;
    let name = file_of("d");
    folder.write(&name, 1);
    index.register(
        "d",
        &[NewFile {
            name: &name,
            bytes: 1,
            total: None,
        }],
    );

    let mut keys = index.keys();
    keys.sort();
    // without the counts the oldest, `a`, would have gone
    assert_eq!(keys, strings(&["a", "c", "d"]));
    assert!(!folder.exists(&file_of("b")));
}
