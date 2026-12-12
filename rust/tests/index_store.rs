//! The index file: written whole, read back after a stop or a kill, and never
//! trusted when it is damaged. Nothing here deletes a cached file.

mod common;

use std::ffi::{CStr, CString};

use common::Folder;
use rncv_core::index::{Index, NewFile, PolicyKind, INDEX_FILE};
use serde_json::Value;

const TEMP: &str = "rncv-core-index.json.tmp";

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

fn start(folder: &Folder) -> rncv_core::index::Started {
    Index::start(&folder.0, PolicyKind::Free, 0.0).unwrap()
}

fn sorted(index: &Index) -> Vec<String> {
    let mut keys = index.keys();
    keys.sort();
    keys
}

fn codes(started: &rncv_core::index::Started) -> Vec<&'static str> {
    started.notices.iter().map(|notice| notice.code).collect()
}

const VALID_ONE: &str = r#"{"version":1,"migrated":true,"entries":[{"key":"k","files":[{"name":"react-native-cache-video-k.ts","bytes":3}]}],"counts":[["k",2]]}"#;

#[test]
fn three_videos_survive_a_clean_stop_and_nothing_else_is_listed() {
    let folder = Folder::new();
    let started = start(&folder);
    for key in ["a", "b", "c"] {
        add(&folder, &started.index, key, 4);
    }
    drop(started);

    let again = start(&folder);

    assert_eq!(sorted(&again.index), ["a", "b", "c"]);
    assert!(again.notices.is_empty(), "a valid index gives no notice");
    let status: Value = serde_json::from_str(&again.index.status()).unwrap();
    assert_eq!(status["files"], 3);
    assert_eq!(status["bytes"], 12);
}

#[test]
fn an_empty_folder_gives_an_empty_index_and_a_loose_file_is_adopted_by_its_name() {
    let folder = Folder::new();
    let started = start(&folder);
    assert!(started.index.keys().is_empty());
    assert!(folder.exists(INDEX_FILE), "the index is written at start");
    drop(started);

    // one file, no index entry for it, and a file that is not a cached one
    folder.write(&file_of("loose"), 5);
    folder.write("somebody-elses.txt", 5);
    folder.write("react-native-cache-video", 5);
    let again = start(&folder);

    // the rule: a cached file nobody lists is adopted as a video named by it
    assert_eq!(again.index.keys(), [file_of("loose")]);
    assert!(folder.exists("somebody-elses.txt"));
    assert!(folder.exists("react-native-cache-video"));
}

#[test]
fn a_file_the_disk_no_longer_has_is_dropped_from_the_index() {
    let folder = Folder::new();
    let started = start(&folder);
    add(&folder, &started.index, "a", 3);
    add(&folder, &started.index, "b", 3);
    drop(started);
    std::fs::remove_file(folder.0.join(file_of("a"))).unwrap();

    let again = start(&folder);

    assert_eq!(sorted(&again.index), ["b"]);
}

#[test]
fn a_write_killed_before_the_rename_leaves_the_old_index() {
    let folder = Folder::new();
    let started = start(&folder);
    add(&folder, &started.index, "a", 3);
    drop(started);
    let before = std::fs::read(folder.0.join(INDEX_FILE)).unwrap();
    // what a kill in the middle of a write leaves: half a temporary file
    std::fs::write(folder.0.join(TEMP), b"{\"version\":1,\"entr").unwrap();

    let again = start(&folder);

    assert_eq!(sorted(&again.index), ["a"]);
    assert!(again.notices.is_empty());
    assert!(!folder.exists(TEMP), "the leftover is removed");
    assert_eq!(std::fs::read(folder.0.join(INDEX_FILE)).unwrap(), before);
}

#[test]
fn a_write_killed_after_the_rename_leaves_the_new_index_whole() {
    let folder = Folder::new();
    let started = start(&folder);
    add(&folder, &started.index, "a", 3);
    add(&folder, &started.index, "b", 3);
    // the process is killed now: no drop, no flush
    std::mem::forget(started);

    let text = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    let json: Value = serde_json::from_str(&text).expect("a whole file, never half of one");
    assert_eq!(json["entries"].as_array().unwrap().len(), 2);
    assert!(!folder.exists(TEMP));
    assert_eq!(sorted(&start(&folder).index), ["a", "b"]);
}

#[test]
fn a_part_of_a_stopped_download_is_removed_and_not_listed() {
    let folder = Folder::new();
    folder.write(&file_of("a"), 3);
    folder.write(&format!("{}.4.core.part", file_of("a")), 9);
    folder.write("react-native-cache-video-b.ts.part", 9);

    let started = start(&folder);

    assert_eq!(started.index.keys(), [file_of("a")]);
    assert!(!folder.exists(&format!("{}.4.core.part", file_of("a"))));
    // the JavaScript proxy's own part file is not the core's to remove
    assert!(folder.exists("react-native-cache-video-b.ts.part"));
    let status: Value = serde_json::from_str(&started.index.status()).unwrap();
    assert_eq!(status["files"], 1);
}

#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_written_is_reported_and_nothing_crashes() {
    use std::os::unix::fs::PermissionsExt;
    let folder = Folder::new();
    folder.write(&file_of("a"), 3);
    let mut permissions = std::fs::metadata(&folder.0).unwrap().permissions();
    permissions.set_mode(0o555);
    std::fs::set_permissions(&folder.0, permissions.clone()).unwrap();
    let writable = std::fs::write(folder.0.join("probe"), b"x").is_ok();

    let outcome = Index::start(&folder.0, PolicyKind::Lfu, 2.0);

    permissions.set_mode(0o755);
    std::fs::set_permissions(&folder.0, permissions).unwrap();
    if writable {
        return; // running as a user the mode does not bind
    }
    let error = outcome.err().expect("refused");
    assert_eq!(error.name(), "unwritable");
    assert_eq!(error.code(), -5);
    assert!(folder.exists(&file_of("a")), "nothing was deleted");
    assert!(!folder.exists(INDEX_FILE));
}

#[test]
fn a_valid_index_of_the_current_version_is_read_without_a_notice() {
    let folder = Folder::new();
    folder.write("react-native-cache-video-k.ts", 3);
    std::fs::write(folder.0.join(INDEX_FILE), VALID_ONE).unwrap();

    let started = start(&folder);

    assert!(started.notices.is_empty());
    assert_eq!(started.index.keys(), ["k"]);
}

#[test]
fn an_empty_file_and_an_index_of_nothing_are_empty_with_a_notice() {
    let folder = Folder::new();
    std::fs::write(folder.0.join(INDEX_FILE), b"").unwrap();
    let started = start(&folder);
    assert_eq!(codes(&started), ["index-empty"]);
    assert!(started.index.keys().is_empty());
    drop(started);

    std::fs::write(
        folder.0.join(INDEX_FILE),
        r#"{"version":1,"migrated":true,"entries":[],"counts":[]}"#,
    )
    .unwrap();
    let started = start(&folder);
    assert_eq!(codes(&started), ["index-empty"]);
}

#[test]
fn a_trailing_byte_makes_a_damaged_index() {
    let folder = Folder::new();
    folder.write("react-native-cache-video-k.ts", 3);
    let damaged = format!("{VALID_ONE}x");
    std::fs::write(folder.0.join(INDEX_FILE), &damaged).unwrap();

    let started = start(&folder);

    assert_eq!(codes(&started), ["index-damaged"]);
    assert_eq!(
        std::fs::read_to_string(folder.0.join("rncv-core-index.damaged-1")).unwrap(),
        damaged
    );
}

#[test]
fn an_unknown_version_and_a_file_that_is_not_json_are_kept_beside_the_new_index() {
    for (content, code) in [
        (
            r#"{"version":9,"entries":[],"counts":[]}"#.to_string(),
            "index-unknown-version",
        ),
        ("this is not json".to_string(), "index-damaged"),
        (r#"[1,2]"#.to_string(), "index-unknown-version"),
    ] {
        let folder = Folder::new();
        folder.write("react-native-cache-video-k.ts", 3);
        folder.write("react-native-cache-video-m.mp4", 4);
        std::fs::write(folder.0.join(INDEX_FILE), &content).unwrap();

        let started = start(&folder);

        assert_eq!(codes(&started), [code], "{content}");
        // the cache folder is not changed: both files still there
        assert!(folder.exists("react-native-cache-video-k.ts"));
        assert!(folder.exists("react-native-cache-video-m.mp4"));
        // the damaged file is kept under a new name, the new index is beside it
        assert_eq!(
            std::fs::read_to_string(folder.0.join("rncv-core-index.damaged-1")).unwrap(),
            content
        );
        assert!(folder.exists(INDEX_FILE));
        assert_ne!(
            std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap(),
            content
        );
        // a second damage does not overwrite the first
        drop(started);
        std::fs::write(folder.0.join(INDEX_FILE), "{").unwrap();
        start(&folder);
        assert!(folder.exists("rncv-core-index.damaged-2"));
        assert!(folder.exists("rncv-core-index.damaged-1"));
    }
}

#[test]
fn after_damage_the_files_are_adopted_by_their_names() {
    let folder = Folder::new();
    folder.write("react-native-cache-video-a.ts", 3);
    folder.write("react-native-cache-video-b.m3u8", 4);
    std::fs::write(folder.0.join(INDEX_FILE), "{ damaged").unwrap();

    let started = start(&folder);

    assert_eq!(
        sorted(&started.index),
        [
            "react-native-cache-video-a.ts",
            "react-native-cache-video-b.m3u8"
        ]
    );
    let status: Value = serde_json::from_str(&started.index.status()).unwrap();
    assert_eq!(status["bytes"], 7);
}

#[test]
fn a_notice_nobody_was_there_to_hear_waits_in_the_poll_queue() {
    let folder = Folder::new();
    std::fs::write(folder.0.join(INDEX_FILE), "{ damaged").unwrap();

    let started = start(&folder);
    assert_eq!(started.notices.len(), 1, "given back at start");

    // JavaScript was not running: the same notice is still queued, once
    let reports = started.index.take_reports();
    assert_eq!(reports.len(), 1);
    let report: Value = serde_json::from_str(&reports[0]).unwrap();
    assert_eq!(report["kind"], "notice");
    assert_eq!(report["code"], "index-damaged");
    assert_eq!(report["id"], started.notices[0].id);
    assert!(started.index.take_reports().is_empty());
}

#[test]
fn removing_and_clearing_delete_only_cached_files() {
    let folder = Folder::new();
    folder.write("react-native-cache-video", 5);
    let started = start(&folder);
    add(&folder, &started.index, "a", 3);
    add(&folder, &started.index, "b", 3);

    // the extra name is a file being written for it; a name outside the cache is ignored
    let removed = started.index.remove(
        "a",
        &[
            file_of("a-part"),
            "../escape".to_string(),
            INDEX_FILE.to_string(),
        ],
    );
    assert_eq!(removed, [file_of("a")]);
    assert!(!folder.exists(&file_of("a")));
    assert!(folder.exists(INDEX_FILE));

    let removed = started.index.clear(&[]);
    assert_eq!(removed, [file_of("b")]);
    assert!(started.index.keys().is_empty());
    assert!(
        folder.exists("react-native-cache-video"),
        "the registry is not ours"
    );
    assert!(folder.exists(INDEX_FILE));
}

// ---- the C API: no call, no index; a call, one index -------------------------------

#[cfg(not(target_os = "android"))]
#[test]
fn the_c_calls_make_no_index_unless_asked_and_one_when_asked() {
    use rncv_core::ios::*;

    fn text(pointer: *mut std::ffi::c_char) -> Value {
        assert!(!pointer.is_null());
        let value = unsafe { CStr::from_ptr(pointer) }
            .to_str()
            .unwrap()
            .to_string();
        unsafe { rncv_core_free(pointer) };
        serde_json::from_str(&value).unwrap()
    }
    let c = |text: &str| CString::new(text).unwrap();

    // a proxy that keeps the JavaScript registry: the folder is not owned
    let folder = Folder::new();
    folder.write(&file_of("a"), 3);
    let path = c(folder.0.to_str().unwrap());
    let answer = text(unsafe { rncv_core_index_start(path.as_ptr(), 1, 2.0, 0) });
    assert_eq!(answer["code"], 0);
    assert!(!folder.exists(INDEX_FILE), "no index file");
    assert_eq!(
        unsafe { rncv_core_index_register(c("a").as_ptr(), c("3\t\tx").as_ptr()) },
        -3
    );
    assert_eq!(rncv_core_index_set_limit(3.0), -3);
    assert!(unsafe { rncv_core_index_remove(c("a").as_ptr()) }.is_null());
    assert_eq!(
        folder.names(),
        [file_of("a")],
        "nothing evicted, nothing made"
    );

    // a bad limit and a bad policy are refused with their codes
    let answer = text(unsafe { rncv_core_index_start(path.as_ptr(), 1, 0.0, 1) });
    assert_eq!(
        (answer["code"].as_i64(), answer["error"].as_str()),
        (Some(-4), Some("bad-limit"))
    );
    let answer = text(unsafe { rncv_core_index_start(path.as_ptr(), 7, 2.0, 1) });
    assert_eq!(answer["code"], -1);
    assert!(!folder.exists(INDEX_FILE));

    // an owned folder
    let answer = text(unsafe { rncv_core_index_start(path.as_ptr(), 1, 2.0, 1) });
    assert_eq!(answer["code"], 0);
    assert!(folder.exists(INDEX_FILE));
    folder.write(&file_of("b"), 4);
    let lines = format!(
        "4\t\t{}\n0\t\t{}\nnot a line\n",
        file_of("b"),
        file_of("zero")
    );
    assert_eq!(
        unsafe { rncv_core_index_register(c("b").as_ptr(), c(&lines).as_ptr()) },
        1
    );
    let status = text(rncv_core_index_status());
    assert_eq!(
        (status["policy"].as_str(), status["entries"].as_u64()),
        (Some("lfu"), Some(2))
    );
    // `a` was adopted, not listed: a count limit counts `b` and `c` only
    folder.write(&file_of("c"), 4);
    let line = format!("4\t\t{}\n", file_of("c"));
    assert_eq!(
        unsafe { rncv_core_index_register(c("c").as_ptr(), c(&line).as_ptr()) },
        1
    );
    assert_eq!(rncv_core_index_set_limit(1.5), -4);
    assert_eq!(rncv_core_index_set_limit(1.0), 0);
    let polled = text(rncv_core_poll());
    assert!(polled["reports"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["kind"] == "evicted"));

    unsafe { rncv_core_index_mark(c("c").as_ptr()) };
    unsafe { rncv_core_index_release(c("c").as_ptr()) };
    let removed = text(unsafe { rncv_core_index_remove(c("c").as_ptr()) });
    assert_eq!(removed, serde_json::json!([file_of("c")]));
    let cleared = text(rncv_core_index_clear());
    assert!(cleared.is_array());
    rncv_core_index_stop();
    assert_eq!(rncv_core_index_set_limit(3.0), -3);
    let answer = text(unsafe { rncv_core_index_start(path.as_ptr(), 1, 2.0, 0) });
    assert_eq!(answer["code"], 0);
}

// ---- REQ-9.6: files adopted at start are not counted videos ---------------------

/// Three HLS videos of eleven files each, written with no index.
fn write_hls_cache(folder: &Folder) -> Vec<String> {
    let mut names = Vec::new();
    for video in ["a", "b", "c"] {
        names.push(format!("react-native-cache-video-{video}.m3u8"));
        for nth in 0..10 {
            names.push(format!("react-native-cache-video-{video}-{nth}.ts"));
        }
    }
    for name in &names {
        folder.write(name, 5);
    }
    names
}

fn present(folder: &Folder, names: &[String]) -> usize {
    names.iter().filter(|name| folder.exists(name)).count()
}

#[test]
fn adopted_hls_files_survive_a_count_limit_whatever_the_state_of_the_index() {
    let states: [(&str, Option<&[u8]>); 4] = [
        ("missing", None),
        ("empty", Some(b"")),
        ("truncated", Some(br#"{"version":1,"migrated":true,"entr"#)),
        (
            "bom",
            Some(b"\xef\xbb\xbf{\"version\":1,\"entries\":[],\"counts\":[]}"),
        ),
    ];
    for (state, content) in states {
        let folder = Folder::new();
        let names = write_hls_cache(&folder);
        if let Some(content) = content {
            std::fs::write(folder.0.join(INDEX_FILE), content).unwrap();
        }

        let started = Index::start(&folder.0, PolicyKind::Lfu, 3.0).unwrap();

        assert_eq!(present(&folder, &names), 33, "{state}: files deleted");
        assert!(started
            .index
            .take_reports()
            .iter()
            .all(|r| !r.contains("evicted")));
        drop(started);
        // a second start reads the index the first one wrote
        let again = Index::start(&folder.0, PolicyKind::Lfu, 3.0).unwrap();
        assert_eq!(
            present(&folder, &names),
            33,
            "{state}: files deleted on restart"
        );
        drop(again);
    }
}

#[test]
fn a_size_limit_may_still_evict_adopted_files() {
    let folder = Folder::new();
    let names = write_hls_cache(&folder);

    let started = Index::start(&folder.0, PolicyKind::LfuSize, 100.0).unwrap();

    assert!(present(&folder, &names) < 33);
    drop(started);
}

#[test]
fn an_index_written_by_the_previous_build_still_loads_and_counts_its_videos() {
    let folder = Folder::new();
    for key in ["k", "j"] {
        folder.write(&file_of(key), 3);
    }
    let text = r#"{"version":1,"migrated":true,"entries":[{"key":"j","files":[{"name":"react-native-cache-video-j.ts","bytes":3}]},{"key":"k","files":[{"name":"react-native-cache-video-k.ts","bytes":3}]}],"counts":[["j",2],["k",1]]}"#;
    std::fs::write(folder.0.join(INDEX_FILE), text).unwrap();

    let started = Index::start(&folder.0, PolicyKind::Lfu, 1.0).unwrap();

    // listed videos are counted: the count limit still evicts one
    assert_eq!(started.index.keys(), ["j"]);
}
