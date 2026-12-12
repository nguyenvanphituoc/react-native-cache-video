//! `dump` lists every cached entry, and `status` reports the totals.

mod common;

use std::ffi::CStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::Folder;
use rncv_core::index::{Index, NewFile, PolicyKind};
use serde_json::Value;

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

fn dump(index: &Index) -> Vec<Value> {
    serde_json::from_str::<Vec<Value>>(&index.dump()).unwrap()
}

#[test]
fn three_cached_videos_are_listed_with_key_size_count_and_last_access() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    add(&folder, &index, "a", 10);
    add(&folder, &index, "b", 20);
    add(&folder, &index, "c", 30);
    index.access("a");
    index.access("a");

    let listed = dump(&index);

    // the one used longest ago first
    let keys: Vec<&str> = listed.iter().map(|e| e["key"].as_str().unwrap()).collect();
    assert_eq!(keys, ["b", "c", "a"]);
    let sizes: Vec<u64> = listed.iter().map(|e| e["size"].as_u64().unwrap()).collect();
    assert_eq!(sizes, [20, 30, 10]);
    let counts: Vec<u64> = listed
        .iter()
        .map(|e| e["count"].as_u64().unwrap())
        .collect();
    assert_eq!(counts, [0, 0, 2]);
    for entry in &listed {
        assert!(entry["lastAccess"].as_u64().unwrap() > 1_000_000_000_000);
        assert_eq!(entry["files"], 1);
        assert_eq!(entry["loose"], false);
    }
    let status: Value = serde_json::from_str(&index.status()).unwrap();
    assert_eq!(status["entries"], 3);
    assert_eq!(status["bytes"], 60);
    assert_eq!(status["files"], 3);
}

#[test]
fn an_empty_cache_lists_nothing_and_ten_thousand_entries_come_in_one_call() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    assert_eq!(index.dump(), "[]");
    drop(index);

    for number in 0..10_000 {
        folder.write(&file_of(&format!("v{number}")), 3);
    }
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;

    let listed = dump(&index);
    assert_eq!(listed.len(), 10_000);
    assert!(listed.iter().all(|entry| entry["loose"] == true));
    let status: Value = serde_json::from_str(&index.status()).unwrap();
    assert_eq!(status["entries"], 10_000);
    assert_eq!(status["bytes"], 30_000);
}

#[test]
fn a_list_taken_while_videos_are_written_never_holds_half_of_one() {
    let folder = Arc::new(Folder::new());
    let index = Index::start(&folder.0, PolicyKind::Free, 0.0)
        .unwrap()
        .index;
    let done = Arc::new(AtomicBool::new(false));
    let writer = {
        let (folder, index, done) = (Arc::clone(&folder), Arc::clone(&index), Arc::clone(&done));
        std::thread::spawn(move || {
            for number in 0..300 {
                let name = file_of(&format!("w{number}"));
                folder.write(&name, 5);
                let files = [NewFile {
                    name: &name,
                    bytes: 5,
                    total: None,
                }];
                index.register(&format!("w{number}"), &files);
                index.access(&format!("w{number}"));
            }
            done.store(true, Ordering::SeqCst);
        })
    };

    let mut lengths = Vec::new();
    while !done.load(Ordering::SeqCst) {
        let listed = dump(&index);
        for entry in &listed {
            assert_eq!(entry["size"], 5, "an entry is whole: {entry}");
            assert_eq!(entry["files"], 1);
        }
        lengths.push(listed.len());
    }
    writer.join().unwrap();

    assert!(
        lengths.windows(2).all(|pair| pair[0] <= pair[1]),
        "only grows"
    );
    assert_eq!(dump(&index).len(), 300);
}

#[test]
fn without_an_index_dump_answers_a_stable_code() {
    use rncv_core::ios::{rncv_core_free, rncv_core_index_dump, rncv_core_index_stop};
    // The one test of this file that uses the app's one index.
    rncv_core_index_stop();
    let owned = |pointer: *mut std::ffi::c_char| {
        assert!(!pointer.is_null());
        // SAFETY: a string the core just returned, freed once.
        unsafe {
            let text = CStr::from_ptr(pointer).to_str().unwrap().to_string();
            rncv_core_free(pointer);
            serde_json::from_str::<Value>(&text).unwrap()
        }
    };

    let answer = owned(rncv_core_index_dump());

    assert_eq!(answer["code"], -3);
    assert_eq!(answer["error"], "no-index");
}
