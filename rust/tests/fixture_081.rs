//! The cache folder that version 0.8.1 leaves, kept in
//! `test-fixtures/cache-0.8.1` (see its README): the core opens it.

mod common;

use std::path::Path;

use common::Folder;
use rncv_core::index::{Index, PolicyKind, Started, INDEX_FILE};
use serde_json::{json, Value};

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test-fixtures/cache-0.8.1");
/// The registry's name in the app's cache folder.
const REGISTRY: &str = "react-native-cache-video";
const LOOSE: [&str; 2] = [
    "react-native-cache-video-v1.mp4",
    "react-native-cache-video-v2.ts",
];
const MP4: &str = "react-native-cache-video-7C4AB6B4.mp4";
const HLS: &str = "react-native-cache-video-5267FFB8.m3u8";
/// Listed by the index and the registry, never written to the folder.
const GONE: &str = "react-native-cache-video-4D32EFE9.mp4";
const DAMAGED: &str = "rncv-core-index.damaged-1";
/// The index of a folder with nothing cached.
const EMPTY: &str = r#"{"version":1,"migrated":true,"entries":[],"counts":[]}"#;

fn kept(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(FIXTURE).join(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

/// Every file the index lists, with its size.
fn listed() -> Vec<(String, u64)> {
    let index: Value = serde_json::from_slice(&kept(INDEX_FILE)).unwrap();
    index["entries"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|entry| entry["files"].as_array().unwrap())
        .map(|file| {
            (
                file["name"].as_str().unwrap().to_string(),
                file["bytes"].as_u64().unwrap(),
            )
        })
        .collect()
}

/// The cache folder of a user of the core: the index, the registry, the loose
/// files and the listed files but one.
fn folder() -> Folder {
    let folder = Folder::new();
    std::fs::write(folder.0.join(INDEX_FILE), kept(INDEX_FILE)).unwrap();
    std::fs::write(folder.0.join(REGISTRY), kept("js-registry.json")).unwrap();
    for name in LOOSE {
        std::fs::write(folder.0.join(name), kept(name)).unwrap();
    }
    for (name, bytes) in listed() {
        if name != GONE {
            folder.write(&name, usize::try_from(bytes).unwrap());
        }
    }
    folder
}

fn open(folder: &Folder) -> Started {
    Index::start(&folder.0, PolicyKind::Free, 0.0).expect("the core opens the folder")
}

fn codes(started: &Started) -> Vec<&'static str> {
    started.notices.iter().map(|notice| notice.code).collect()
}

fn dump(started: &Started) -> Vec<Value> {
    serde_json::from_str(&started.index.dump()).unwrap()
}

/// One video of the dump: its files, bytes, use count and whether it is loose.
fn video(dump: &[Value], key: &str) -> (u64, u64, u64, bool) {
    let found = dump.iter().find(|video| video["key"] == key);
    let found = found.unwrap_or_else(|| panic!("{key} is not listed"));
    (
        found["files"].as_u64().unwrap(),
        found["size"].as_u64().unwrap(),
        found["count"].as_u64().unwrap(),
        found["loose"].as_bool().unwrap(),
    )
}

fn sorted(mut keys: Vec<String>) -> Vec<String> {
    keys.sort();
    keys
}

/// The videos of the folder: the two that have their files and the two loose ones.
fn expected() -> Vec<String> {
    sorted([HLS, MP4, LOOSE[0], LOOSE[1]].map(String::from).to_vec())
}

#[test]
fn every_video_is_listed() {
    let folder = folder();
    let started = open(&folder);

    assert!(codes(&started).is_empty(), "{:?}", codes(&started));
    assert_eq!(sorted(started.index.keys()), expected());
    let videos = dump(&started);
    // the count of 5 is the index's: the registry says 3
    assert_eq!(video(&videos, HLS), (3, 472, 5, false));
    assert_eq!(video(&videos, MP4), (1, 512, 1, false));
    for name in LOOSE {
        let bytes = kept(name).len() as u64;
        assert_eq!(video(&videos, name), (1, bytes, 0, true), "{name}");
        assert_eq!(std::fs::read(folder.0.join(name)).unwrap(), kept(name));
    }
}

#[test]
fn every_video_is_listed_from_the_registry_when_there_is_no_index() {
    let folder = folder();
    std::fs::remove_file(folder.0.join(INDEX_FILE)).unwrap();

    let started = open(&folder);

    assert!(codes(&started).is_empty(), "{:?}", codes(&started));
    assert_eq!(sorted(started.index.keys()), expected());
    let videos = dump(&started);
    assert_eq!(video(&videos, HLS), (3, 472, 3, false));
    assert_eq!(video(&videos, MP4), (1, 512, 1, false));
    let written = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    assert!(written.contains("\"total\":512") && written.contains("\"total\":188"));
    assert_eq!(
        std::fs::read(folder.0.join(REGISTRY)).unwrap(),
        kept("js-registry.json")
    );
}

#[test]
fn an_index_with_no_entry_lists_nothing() {
    let folder = Folder::new();
    std::fs::write(folder.0.join(INDEX_FILE), EMPTY).unwrap();
    std::fs::write(folder.0.join(REGISTRY), kept("js-registry.json")).unwrap();

    let started = open(&folder);

    assert_eq!(codes(&started), ["index-empty"]);
    assert!(started.index.keys().is_empty());
    assert!(
        !folder.exists(DAMAGED),
        "an empty index is not a damaged one"
    );
}

#[test]
fn an_index_cut_off_in_an_entry_keeps_the_files() {
    let folder = folder();
    let whole = String::from_utf8(kept(INDEX_FILE)).unwrap();
    let inside = whole.find("4AA2BDDF").expect("a segment of the HLS entry");
    let cut = &whole[..inside];
    std::fs::write(folder.0.join(INDEX_FILE), cut).unwrap();
    let mut files: Vec<(String, Vec<u8>)> = folder
        .names()
        .into_iter()
        .filter(|name| name.starts_with("react-native-cache-video-"))
        .map(|name| {
            let bytes = std::fs::read(folder.0.join(&name)).unwrap();
            (name, bytes)
        })
        .collect();
    files.sort();
    assert_eq!(files.len(), 6);

    let started = open(&folder);

    assert_eq!(codes(&started), ["index-damaged"]);
    for (name, bytes) in &files {
        let now = std::fs::read(folder.0.join(name)).ok();
        assert_eq!(now.as_ref(), Some(bytes), "{name} is kept");
    }
    // each file is adopted by its name, and the cut index is set aside
    let names = files.into_iter().map(|(name, _)| name).collect();
    assert_eq!(sorted(started.index.keys()), sorted(names));
    assert_eq!(
        std::fs::read_to_string(folder.0.join(DAMAGED)).unwrap(),
        cut
    );
}

#[test]
fn a_second_open_lists_the_same_videos() {
    let folder = folder();
    let first = open(&folder);
    let videos = dump(&first);
    assert_eq!(videos.len(), 4);
    drop(first);

    let second = open(&folder);

    assert!(codes(&second).is_empty(), "{:?}", codes(&second));
    assert_eq!(json!(dump(&second)), json!(videos));
}

#[test]
fn an_entry_whose_file_is_missing_is_dropped_and_the_others_stay() {
    assert!(listed().iter().any(|(name, _)| name == GONE));
    let folder = folder();
    assert!(!folder.exists(GONE));

    let started = open(&folder);

    let keys = sorted(started.index.keys());
    assert!(!keys.contains(&GONE.to_string()), "{keys:?}");
    assert_eq!(keys, expected(), "the others stay");
    let written = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    assert!(!written.contains(GONE), "{written}");
}
