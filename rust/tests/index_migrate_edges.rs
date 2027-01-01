//! The migration of the JavaScript registry, edge cases: a start that is killed,
//! loose files, damaged indexes and a folder that cannot be read.

mod common;

use common::{caching, respond, Folder, Player, Upstream};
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

    // a size limit counts them with the rest: they go first, until two videos
    // are left
    let sized = Index::start(&folder.0, PolicyKind::LfuSize, 30.0).unwrap();
    assert_eq!(sized.index.keys().len(), 2);
    assert!(
        !folder.exists(&name("stray2.ts")) && folder.exists(&name("movie.mp4")),
        "the one nobody listed goes before a listed one"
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
