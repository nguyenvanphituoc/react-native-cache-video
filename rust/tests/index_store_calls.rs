//! The index through the C calls, and the files adopted at start. Nothing here
//! deletes a cached file.

mod common;

use std::ffi::{CStr, CString};

use common::Folder;
use rncv_core::index::{Index, PolicyKind, INDEX_FILE};
use serde_json::Value;

fn file_of(key: &str) -> String {
    format!("react-native-cache-video-{key}.ts")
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
