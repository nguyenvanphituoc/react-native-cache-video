//! What the folder holds and what leaves it: old temporary files, files nobody
//! listed, the limits and a disk that takes nothing.

mod common;

use std::ffi::CString;
use std::fs::File;
use std::time::{Duration, SystemTime};

use common::videos::{answered, App};
use common::{addresses, caching, Folder};
use rncv_core::index::{Index, NewFile, PolicyKind};
use rncv_core::ios::*;

const PREFIX: &str = "react-native-cache-video-";

fn file_of(key: &str) -> String {
    format!("{PREFIX}{key}")
}

/// Sets the file's time of change `seconds` back.
fn age(folder: &Folder, name: &str, seconds: u64) {
    let file = File::options()
        .write(true)
        .open(folder.0.join(name))
        .unwrap();
    let then = SystemTime::now() - Duration::from_secs(seconds);
    file.set_modified(then).unwrap();
}

#[test]
fn removes_the_old_part_files_of_the_library_and_nothing_else() {
    let folder = Folder::new();
    let names = [
        file_of("1A.mp4.part"),
        file_of("2B.m3u8.part"),
        file_of("3C-0-9.ts.part"),
        "someone-elses.part".to_string(),
        "react-native-cache-video.part".to_string(),
        file_of("4D.mp4"),
    ];
    for name in &names {
        folder.write(name, 4);
        age(&folder, name, 3600);
    }
    let _server = caching(folder.0.clone());
    assert_eq!(
        folder.names(),
        [
            file_of("4D.mp4"),
            "react-native-cache-video.part".to_string(),
            "someone-elses.part".to_string(),
        ]
    );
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

#[test]
fn a_count_limit_takes_the_files_nobody_listed_first_the_oldest_first() {
    let folder = Folder::new();
    for (at, key) in ["old0.mp4", "old1.mp4", "old2.mp4"].into_iter().enumerate() {
        folder.write(&file_of(key), 10);
        age(&folder, &file_of(key), 300 - at as u64);
    }
    let index = Index::start(&folder.0, PolicyKind::Lfu, 2.0).unwrap().index;
    assert_eq!(index.keys(), [file_of("old1.mp4"), file_of("old2.mp4")]);
    add(&folder, &index, "new0", 10);
    assert_eq!(index.keys(), [file_of("old2.mp4"), "new0".to_string()]);
    add(&folder, &index, "new1", 10);
    assert_eq!(index.keys(), ["new0", "new1"]);
}

#[test]
fn a_size_limit_takes_the_files_nobody_listed_before_a_new_video() {
    let folder = Folder::new();
    for key in ["old0.mp4", "old1.mp4", "old2.mp4"] {
        folder.write(&file_of(key), 10);
    }
    let index = Index::start(&folder.0, PolicyKind::LfuSize, 40.0)
        .unwrap()
        .index;
    add(&folder, &index, "new0", 10);
    index.access("new0");
    add(&folder, &index, "new1", 20);
    add(&folder, &index, "new2", 10);
    assert_eq!(index.keys(), ["new0", "new1", "new2"]);
}

#[test]
fn a_size_pass_goes_on_until_the_cache_is_within_its_limit() {
    let folder = Folder::new();
    let index = Index::start(&folder.0, PolicyKind::LfuSize, 1000.0)
        .unwrap()
        .index;
    for number in 0..30 {
        add(&folder, &index, &format!("v{number}"), 10);
    }
    index.set_limit(50.0).unwrap();
    assert_eq!(index.keys().len(), 5);
}

fn index_start(app: &App, policy: i32, capacity: f64) -> serde_json::Value {
    let folder = CString::new(app.folder.0.to_str().unwrap()).unwrap();
    // SAFETY: the text outlives the call.
    answered(unsafe { rncv_core_index_start(folder.as_ptr(), policy, capacity, 1) })
}

#[test]
fn clear_works_when_the_index_could_not_be_written_at_start() {
    let app = App::new();
    app.folder.write(&file_of("1.mp4"), 10);
    app.folder.write(&file_of("2.ts"), 10);
    app.folder.write("not-the-librarys", 10);
    // The temporary index cannot be written: what a full disk does.
    std::fs::create_dir(app.folder.0.join("rncv-core-index.json.tmp")).unwrap();
    assert!(index_start(&app, 2, 100.0)["code"].as_i64().unwrap() < 0);
    let removed = answered(rncv_core_index_clear());
    assert_eq!(removed.as_array().map(Vec::len), Some(2), "{removed}");
    assert!(!app.folder.exists(&file_of("1.mp4")) && !app.folder.exists(&file_of("2.ts")));
    assert!(app.folder.exists("not-the-librarys"));
}

const HLS: &str = "https://videos.test/loose/index.m3u8";
const OTHER: &str = "https://videos.test/loose/other.m3u8";

/// A playlist of `segments`, as an earlier run left it, and its files.
fn left(app: &App, address: &str, segments: &[&str]) {
    let lines: String = segments
        .iter()
        .map(|name| format!("#EXTINF:1,\n{name}\n"))
        .collect();
    let playlist = format!("#EXTM3U\n{lines}#EXT-X-ENDLIST\n");
    std::fs::write(app.folder.file(address), playlist).unwrap();
    for name in segments {
        let file = app
            .folder
            .file(&address.replace(&address[address.rfind('/').unwrap() + 1..], name));
        std::fs::write(file, b"segment").unwrap();
    }
}

#[test]
fn removing_a_video_takes_its_loose_segments_too() {
    let app = App::new();
    left(&app, HLS, &["seg0.ts", "seg1.ts"]);
    assert_eq!(index_start(&app, 0, 0.0)["code"], 0);
    let removed = app.remove(HLS);
    assert_eq!(removed["removed"].as_array().unwrap().len(), 3, "{removed}");
    let cached: Vec<String> = app.folder.names();
    assert!(
        !cached.iter().any(|name| name.starts_with(PREFIX)),
        "{cached:?}"
    );
    assert_eq!(
        answered(rncv_core_index_dump())["entries"]
            .as_array()
            .unwrap()
            .len(),
        0
    );
}

#[test]
fn removing_a_video_leaves_the_loose_files_another_one_lists() {
    for (indexed, played_too) in [(true, false), (true, true), (false, false)] {
        let app = App::new();
        left(&app, HLS, &["seg0.ts", "shared.ts"]);
        left(&app, OTHER, &["shared.ts"]);
        if indexed {
            assert_eq!(index_start(&app, 0, 0.0)["code"], 0);
        }
        // Played first, the removed video takes the shared file in.
        if played_too {
            assert_eq!(addresses(app.port, HLS).len(), 2);
        }
        // The other video is played: the core learns what it lists.
        assert_eq!(addresses(app.port, OTHER).len(), 1);
        app.remove(HLS);
        let shared = app.folder.file("https://videos.test/loose/shared.ts");
        assert!(shared.is_file(), "indexed: {indexed}, played: {played_too}");
        assert!(!app
            .folder
            .file("https://videos.test/loose/seg0.ts")
            .exists());
        assert!(!app.folder.file(HLS).exists());
    }
}

#[test]
fn a_played_video_takes_in_its_loose_segments() {
    let app = App::new();
    left(&app, HLS, &["seg0.ts", "seg1.ts"]);
    assert_eq!(index_start(&app, 1, 3.0)["code"], 0);
    assert_eq!(addresses(app.port, HLS).len(), 2);
    let dump = answered(rncv_core_index_dump());
    let entries = dump["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 1, "{dump}");
    assert_eq!(
        (&entries[0]["files"], &entries[0]["loose"]),
        (&3.into(), &false.into())
    );
}
