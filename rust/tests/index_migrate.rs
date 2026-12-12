//! The first start of a folder carries the JavaScript registry (version 2, the
//! file `react-native-cache-video`) over once. The core only reads that file.

mod common;

use common::{caching, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::index::{Index, PolicyKind, INDEX_FILE};
use serde_json::{json, Value};

const REGISTRY: &str = "react-native-cache-video";
const FILE: &[u8] = b"0123456789";

fn name(key: &str) -> String {
    format!("react-native-cache-video-{key}")
}

fn path(folder: &Folder, key: &str) -> String {
    folder.0.join(name(key)).to_string_lossy().into_owned()
}

fn write_registry(folder: &Folder, registry: &Value) -> Vec<u8> {
    let bytes = serde_json::to_vec(registry).unwrap();
    std::fs::write(folder.0.join(REGISTRY), &bytes).unwrap();
    bytes
}

fn start(folder: &Folder) -> rncv_core::index::Started {
    Index::start(&folder.0, PolicyKind::Free, 0.0).unwrap()
}

fn codes(started: &rncv_core::index::Started) -> Vec<&'static str> {
    started.notices.iter().map(|notice| notice.code).collect()
}

/// Two videos: an HLS one with a playlist and two segments, one of them a part
/// with a known total; and an MP4 with its total.
fn two_videos(folder: &Folder) -> Value {
    for (key, bytes) in [
        ("hls.m3u8", 4),
        ("s0.ts", 5),
        ("s1-2-5.ts", 6),
        ("movie.mp4", 7),
    ] {
        folder.write(&name(key), bytes);
    }
    json!({
        "version": 2,
        "lruCachedLocalFiles": [
            ["https://cdn.example.com/hls.m3u8", {
                "kind": "hls",
                "playlistPath": path(folder, "hls.m3u8"),
                "segmentPaths": [path(folder, "s0.ts"), path(folder, "s1-2-5.ts")],
                "bytes": 15
            }],
            ["https://cdn.example.com/movie.mp4", {
                "kind": "media", "path": path(folder, "movie.mp4"), "bytes": 7, "totalLength": 700
            }]
        ],
        "referenceBit": {
            "https://cdn.example.com/hls.m3u8": 3,
            "https://cdn.example.com/movie.mp4": 1
        },
        "segmentTotalLengths": { path(folder, "s1-2-5.ts"): 10 }
    })
}

#[test]
fn both_videos_come_over_with_their_totals_and_the_old_file_is_left_alone() {
    let folder = Folder::new();
    let registry = two_videos(&folder);
    let old = write_registry(&folder, &registry);

    let started = start(&folder);

    assert!(started.notices.is_empty());
    // the owner of a video is the name of its main file
    assert_eq!(started.index.keys(), [name("hls.m3u8"), name("movie.mp4")]);
    let status: Value = serde_json::from_str(&started.index.status()).unwrap();
    assert_eq!(
        (status["entries"].as_u64(), status["files"].as_u64()),
        (Some(2), Some(4))
    );
    assert_eq!(status["bytes"], 22);
    assert_eq!(
        std::fs::read(folder.0.join(REGISTRY)).unwrap(),
        old,
        "never written"
    );

    // what the index wrote holds the totals and the counts
    let text = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    let written: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        written["counts"],
        json!([[name("hls.m3u8"), 3], [name("movie.mp4"), 1]])
    );
    assert!(text.contains("\"total\":10") && text.contains("\"total\":700"));
}

#[test]
fn the_next_ranged_request_is_answered_206_from_disk_with_no_origin_request() {
    let origin = Upstream::new(|_, stream| respond(stream, 200, "", FILE));
    let folder = Folder::new();
    let address = origin.url("/v/seg1.ts");
    // what the JavaScript proxy kept for `bytes=2-5`, and its registry
    let whole = folder.file(&address);
    let stem = whole.file_stem().unwrap().to_str().unwrap().to_string();
    let part = format!("{stem}-2-5.ts");
    std::fs::write(folder.0.join(&part), b"2345").unwrap();
    let registry = json!({
        "version": 2,
        "lruCachedLocalFiles": [["k", {
            "kind": "media", "path": folder.0.join(&part).to_string_lossy(), "bytes": 4,
            "totalLength": 10
        }]],
        "referenceBit": { "k": 1 },
        "segmentTotalLengths": {}
    });
    write_registry(&folder, &registry);
    let started = start(&folder);
    assert_eq!(started.index.keys(), std::slice::from_ref(&part));
    let server = caching(folder.0.clone());

    let mut player = Player::ask(
        server.port(),
        "GET",
        &proxied(&address),
        "Range: bytes=2-5\r\n",
    );
    assert_eq!(player.status(), 206);
    assert_eq!(player.header("content-range"), Some("bytes 2-5/10"));
    let (body, complete) = player.finish();
    assert!(complete);
    assert_eq!(body, b"2345");
    settle();
    assert_eq!(origin.requests(), 0, "answered from disk");
}

#[test]
fn an_empty_registry_an_entry_without_its_file_and_a_stray_total_are_handled() {
    // zero entries
    let folder = Folder::new();
    write_registry(
        &folder,
        &json!({"version": 2, "lruCachedLocalFiles": [], "referenceBit": {}}),
    );
    let started = start(&folder);
    assert!(started.index.keys().is_empty());
    assert!(started.notices.is_empty());
    drop(started);

    // one entry whose file is gone; a total for a path that is no entry's
    let folder = Folder::new();
    folder.write(&name("stray.ts"), 3);
    write_registry(
        &folder,
        &json!({
            "version": 2,
            "lruCachedLocalFiles": [["gone", {
                "kind": "media", "path": path(&folder, "gone.mp4"), "bytes": 5
            }]],
            "referenceBit": { "gone": 4 },
            "segmentTotalLengths": {
                path(&folder, "stray.ts"): 30,
                path(&folder, "nothing.ts"): 40
            }
        }),
    );
    let started = start(&folder);
    // the missing one is dropped; the stray file is kept, with its total
    assert_eq!(started.index.keys(), [name("stray.ts")]);
    let text = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    assert!(text.contains("\"total\":30"));
    assert!(!text.contains("nothing.ts") && !text.contains("gone.mp4"));
    assert!(!text.contains("\"total\":40"));
}

#[test]
fn an_unreadable_registry_gives_a_notice_and_changes_nothing() {
    let cases = [
        ("not json at all".to_string(), "not readable JSON"),
        (
            json!({"version": 1, "lruCachedLocalFiles": [], "referenceBit": {}}).to_string(),
            "not of version 2",
        ),
        (
            json!({"version": 3, "lruCachedLocalFiles": [], "referenceBit": {}}).to_string(),
            "not of version 2",
        ),
        // the old, untagged shape
        (
            json!({"lruCachedLocalFiles": [["k", "/x"]], "referenceBit": {}}).to_string(),
            "not of version 2",
        ),
    ];
    for (registry, reason) in cases {
        let folder = Folder::new();
        folder.write(&name("a.ts"), 3);
        std::fs::write(folder.0.join(REGISTRY), &registry).unwrap();

        let started = start(&folder);

        assert_eq!(codes(&started), ["migration-skipped"], "{registry}");
        assert!(started.notices[0].detail.contains(reason), "{registry}");
        assert_eq!(
            std::fs::read_to_string(folder.0.join(REGISTRY)).unwrap(),
            registry
        );
        // nothing deleted; the file is adopted by its name like any loose one
        assert!(folder.exists(&name("a.ts")));
        assert_eq!(started.index.keys(), [name("a.ts")]);
    }
}

#[test]
fn a_second_start_does_not_read_the_old_file_and_a_removed_video_stays_removed() {
    let folder = Folder::new();
    let registry = two_videos(&folder);
    write_registry(&folder, &registry);
    let started = start(&folder);
    let removed = started.index.remove(&name("movie.mp4"), &[]);
    assert_eq!(removed, [name("movie.mp4")]);
    drop(started);

    // the old file is still there, and a video of it is whole on disk again
    folder.write(&name("movie.mp4"), 7);
    let again = start(&folder);

    // were the registry read again, the HLS video would be one entry of three
    // files, and the MP4 would be back under its registry entry with its total
    // of 700; it is adopted as a loose file instead, without that total
    assert!(again.notices.is_empty());
    let text = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    assert!(!text.contains("\"total\":700"), "{text}");
    drop(again);

    // a video added to the old file after the first start is not read either
    folder.write(&name("later.m3u8"), 2);
    folder.write(&name("later0.ts"), 2);
    let mut registry = registry;
    registry["lruCachedLocalFiles"]
        .as_array_mut()
        .unwrap()
        .push(json!(["later", {
            "kind": "hls",
            "playlistPath": path(&folder, "later.m3u8"),
            "segmentPaths": [path(&folder, "later0.ts")],
            "bytes": 4
        }]));
    write_registry(&folder, &registry);
    let third = start(&folder);
    assert!(
        third.index.keys().contains(&name("later0.ts")),
        "two loose files, not one video"
    );
    assert!(third.index.keys().contains(&name("later.m3u8")));
}

#[test]
fn a_start_killed_during_the_migration_migrates_again_to_the_same_index() {
    let folder = Folder::new();
    let registry = two_videos(&folder);
    let old = write_registry(&folder, &registry);
    let first = start(&folder);
    let keys = first.index.keys();
    let written = std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap();
    std::mem::forget(first);
    // killed before the index was renamed into place: there is none
    std::fs::remove_file(folder.0.join(INDEX_FILE)).unwrap();
    assert_eq!(std::fs::read(folder.0.join(REGISTRY)).unwrap(), old);

    let second = start(&folder);

    assert_eq!(second.index.keys(), keys);
    assert_eq!(
        std::fs::read_to_string(folder.0.join(INDEX_FILE)).unwrap(),
        written
    );
}

#[test]
fn files_the_old_registry_does_not_list_are_kept_as_loose_and_leave_only_by_size_remove_or_clear() {
    let folder = Folder::new();
    let registry = two_videos(&folder);
    write_registry(&folder, &registry);
    folder.write(&name("stray1.ts"), 50);
    folder.write(&name("stray2.ts"), 60);

    // a count limit neither counts nor evicts what nobody listed
    let counted = Index::start(&folder.0, PolicyKind::Lfu, 2.0).unwrap();
    assert_eq!(counted.index.keys().len(), 4);
    assert!(folder.exists(&name("stray1.ts")) && folder.exists(&name("stray2.ts")));
    let listed: Vec<Value> = serde_json::from_str(&counted.index.dump()).unwrap();
    let loose: Vec<&str> = listed
        .iter()
        .filter(|entry| entry["loose"] == true)
        .map(|entry| entry["key"].as_str().unwrap())
        .collect();
    assert_eq!(loose, [name("stray1.ts"), name("stray2.ts")]);
    drop(counted);

    // `remove` takes one, `clear` the rest
    let again = start(&folder);
    assert_eq!(
        again.index.remove(&name("stray1.ts"), &[]),
        [name("stray1.ts")]
    );
    assert!(!folder.exists(&name("stray1.ts")));
    drop(again);

    // a size limit counts them with the rest: the counted video used least
    // goes first, until two videos are left
    let sized = Index::start(&folder.0, PolicyKind::LfuSize, 30.0).unwrap();
    assert_eq!(sized.index.keys().len(), 2);
    assert!(
        !folder.exists(&name("movie.mp4")),
        "the counted one used least"
    );
    drop(sized);

    let last = start(&folder);
    last.index.clear(&[]);
    for key in ["hls.m3u8", "s0.ts", "s1-2-5.ts", "movie.mp4", "stray2.ts"] {
        assert!(!folder.exists(&name(key)), "{key}");
    }
}

#[test]
fn an_index_of_an_unknown_version_and_a_damaged_one_delete_nothing_and_are_logged() {
    let folder = Folder::new();
    rncv_core::log::configure("debug", 1000.0).unwrap();
    let _ = rncv_core::log::take_events();
    for (index, code) in [
        (
            r#"{"version":99,"entries":[],"counts":[]}"#,
            "index-unknown-version",
        ),
        ("{ not json", "index-damaged"),
    ] {
        folder.write(&name("keep.ts"), 5);
        std::fs::write(folder.0.join(INDEX_FILE), index).unwrap();

        let started = start(&folder);

        assert_eq!(codes(&started), [code]);
        assert!(folder.exists(&name("keep.ts")), "nothing is deleted");
        assert_eq!(started.index.keys(), [name("keep.ts")]);
        drop(started);
    }

    let (events, _) = rncv_core::log::take_events();
    rncv_core::log::configure("off", 256.0).unwrap();
    for code in ["index-unknown-version", "index-damaged"] {
        let logged = events.iter().any(|line| {
            let line: Value = serde_json::from_str(line).unwrap();
            line["event"] == "index_notice" && line["code"] == code
        });
        assert!(logged, "{code} is a log event");
    }
}

#[cfg(unix)]
#[test]
fn a_folder_that_cannot_be_read_is_reported_and_the_origin_still_serves() {
    use std::os::unix::fs::PermissionsExt;
    let origin = Upstream::new(|_, stream| respond(stream, 200, "", FILE));
    let folder = Folder::new();
    std::fs::set_permissions(&folder.0, std::fs::Permissions::from_mode(0o000)).unwrap();
    let unreadable = std::fs::read_dir(&folder.0).is_err();

    let refused = Index::start(&folder.0, PolicyKind::Free, 0.0).err();
    let server = caching(folder.0.clone());
    let (status, body) = Player::get(server.port(), &origin.url("/v/seg1.ts")).whole();
    drop(server);

    std::fs::set_permissions(&folder.0, std::fs::Permissions::from_mode(0o755)).unwrap();
    if unreadable {
        // the core reports it, runs no index and the player is served
        assert_eq!(refused, Some(rncv_core::index::IndexError::Unwritable));
        assert_eq!((status, body), (200, FILE.to_vec()));
    }
}
