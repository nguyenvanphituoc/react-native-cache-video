//! What JavaScript registers, and what the server writes: the files the index
//! accepts or refuses, and the files written while the option was off.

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

    fn keys(&self) -> Vec<String> {
        let mut keys = self.index.keys();
        keys.sort();
        keys
    }
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|item| item.to_string()).collect()
}

fn total(rig: &Rig) -> u64 {
    let status: Value = serde_json::from_str(&rig.index.status()).unwrap();
    status["bytes"].as_u64().unwrap()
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
