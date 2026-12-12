//! The core's index decides what is evicted. The first group replays, case by
//! case, the sequences of the JavaScript policy tests (`registry-eviction`,
//! `read-eviction`, `eviction-download-guard`) and the code of
//! `src/Provider/MemoryCache*.ts`: the core must pick the same victims.
//!
//! A JavaScript `put` is `add` here (a new key starts at count 0, "not counted
//! yet") and a JavaScript `get` is `access`.

mod common;

use std::sync::Arc;

use common::{addresses, caching, eventually, follow, respond, Folder, Upstream};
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

// ---- REQ-8: what JavaScript registers ------------------------------------------

#[test]
fn a_file_of_nothing_is_refused_and_a_file_of_exactly_the_limit_is_kept() {
    let rig = rig(PolicyKind::LfuSize, MIB as f64);
    let empty = file_of("empty");
    rig.folder.write(&empty, 0);
    let refused = |bytes| {
        rig.index.register(
            "empty",
            &[NewFile {
                name: &empty,
                bytes,
                total: None,
            }],
        )
    };
    assert_eq!(refused(0), 0, "no bytes given");
    assert_eq!(refused(9), 0, "no bytes on disk");
    assert!(rig.keys().is_empty());

    assert_eq!(rig.add("exact", MIB as usize), 1);
    assert_eq!(rig.keys(), strings(&["exact"]));
    assert_eq!(total(&rig), MIB);
}

#[test]
fn a_path_outside_the_folder_a_parent_reference_or_a_missing_file_is_refused() {
    let rig = rig(PolicyKind::Free, 0.0);
    let elsewhere = Folder::new();
    elsewhere.write("outside.ts", 5);
    rig.folder.write("react-native-cache-video-in.ts", 5);
    let outside = elsewhere
        .0
        .join("outside.ts")
        .to_string_lossy()
        .into_owned();
    let try_name = |name: &str| {
        rig.index.register(
            "a",
            &[NewFile {
                name,
                bytes: 5,
                total: None,
            }],
        )
    };

    assert_eq!(try_name(&outside), 0);
    assert_eq!(try_name("../outside.ts"), 0);
    assert_eq!(try_name("sub/../react-native-cache-video-in.ts"), 0);
    assert_eq!(try_name("react-native-cache-video-gone.ts"), 0);
    assert_eq!(try_name(""), 0);
    assert_eq!(try_name("."), 0);
    assert!(rig.keys().is_empty(), "nothing indexed");
    assert_eq!(total(&rig), 0);

    assert_eq!(try_name("react-native-cache-video-in.ts"), 1);
}

#[test]
fn the_same_file_registered_twice_is_one_entry() {
    let rig = rig(PolicyKind::Free, 0.0);
    assert_eq!(rig.add("a", 7), 1);
    assert_eq!(rig.add("a", 7), 1);

    assert_eq!(rig.keys(), strings(&["a"]));
    let status: Value = serde_json::from_str(&rig.index.status()).unwrap();
    assert_eq!(status["entries"], 1);
    assert_eq!(status["files"], 1);
    assert_eq!(status["bytes"], 7);
}

#[test]
fn the_index_files_and_the_javascript_registry_are_not_cached_files() {
    let rig = rig(PolicyKind::Free, 0.0);
    rig.folder.write("react-native-cache-video", 5);
    let refused = rig.index.register(
        "a",
        &[NewFile {
            name: "react-native-cache-video",
            bytes: 5,
            total: None,
        }],
    );
    assert_eq!(refused, 0);
    let index_file = rig
        .folder
        .names()
        .into_iter()
        .find(|name| !name.starts_with("react-native-cache-video"))
        .unwrap();
    assert_eq!(
        rig.index.register(
            "a",
            &[NewFile {
                name: &index_file,
                bytes: 5,
                total: None
            }]
        ),
        0
    );
}

// ---- through the server: the journal feeds the index -----------------------------

#[test]
fn files_the_server_writes_register_and_the_limit_holds_without_a_poll() {
    let origin = Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let body: &str = match target.split('?').next().unwrap() {
            "/a.m3u8" => "#EXTM3U\n#EXTINF:2.0,\nsa.ts\n#EXT-X-ENDLIST\n",
            "/b.m3u8" => "#EXTM3U\n#EXTINF:2.0,\nsb.ts\n#EXT-X-ENDLIST\n",
            _ => "segment-bytes",
        };
        respond(stream, 200, "", body.as_bytes());
    });
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Lfu, 1.0).unwrap().index;
    let server = caching(folder.0.clone());
    server.journal().attach(Some(Arc::clone(&index)));
    let port = server.port();

    for video in ["a", "b"] {
        let playlist = origin.url(&format!("/{video}.m3u8"));
        let segment = addresses(port, &playlist);
        assert_eq!(segment.len(), 1);
        assert_eq!(follow(port, &segment[0]).whole().0, 200);
        let owner = folder
            .file(&playlist)
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        eventually("the video to be registered", || {
            index.keys().contains(&owner)
        });
        eventually("its segment to be registered", || {
            let status: Value = serde_json::from_str(&index.status()).unwrap();
            status["files"].as_u64().unwrap() >= 2
        });
        if video == "a" {
            eventually("the segment of a on disk", || folder.names().len() >= 3);
        }
    }

    let owner_b = folder
        .file(&origin.url("/b.m3u8"))
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(index.keys(), vec![owner_b]);
    let reports: Vec<Value> = serde_json::from_str::<Value>(&server.journal().take(port)).unwrap()
        ["reports"]
        .as_array()
        .unwrap()
        .clone();
    assert!(
        reports.iter().any(|report| report["kind"] == "evicted"),
        "{reports:?}"
    );
}

// ---- REQ-9.7: files written while the option was off ----------------------------

#[test]
fn files_written_by_the_default_proxy_are_kept_and_evict_nothing_listed() {
    let folder = Folder::new();
    let first = Index::start(&folder.0, PolicyKind::Lfu, 2.0).unwrap().index;
    for key in ["a", "b"] {
        let name = file_of(key);
        folder.write(&name, 4);
        first.register(
            key,
            &[NewFile {
                name: &name,
                bytes: 4,
                total: None,
            }],
        );
    }
    drop(first);
    // the default proxy writes while the option is off
    for nth in 0..6 {
        folder.write(&format!("react-native-cache-video-p-{nth}.ts"), 4);
    }

    let started = Index::start(&folder.0, PolicyKind::Lfu, 2.0).unwrap();

    let kept = folder.names().iter().filter(|n| n.ends_with(".ts")).count();
    assert_eq!(kept, 8);
    assert!(started.index.keys().contains(&"a".to_string()));
    assert!(started.index.keys().contains(&"b".to_string()));
    assert!(started
        .index
        .take_reports()
        .iter()
        .all(|r| !r.contains("evicted")));
    // a listed video is still counted: a new third one evicts a listed one
    let name = file_of("c");
    folder.write(&name, 4);
    started.index.register(
        "c",
        &[NewFile {
            name: &name,
            bytes: 4,
            total: None,
        }],
    );
    let evicted: Vec<String> = started
        .index
        .take_reports()
        .iter()
        .filter_map(|r| serde_json::from_str::<Value>(r).ok())
        .filter(|j| j["kind"] == "evicted")
        .map(|j| j["owner"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(evicted.len(), 1);
    assert!(!evicted[0].contains("-p-"), "{evicted:?}");
}
