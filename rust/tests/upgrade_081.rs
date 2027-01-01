//! A cache folder as version 0.8.1 left it (`test-fixtures/cache-0.8.1`, see its
//! README) is still served: looked up through the C interface, and played with
//! the origin out of reach.

mod common;

use std::ffi::CString;
use std::io;
use std::path::Path;
use std::time::Duration;

use common::videos::{answered, App};
use common::{denylist, Player};
use rncv_core::ios::{rncv_core_index_dump, rncv_core_index_start, rncv_core_index_stop};
use rncv_core::origin::{Guard, Origin};
use rncv_core::server::{Cache, Server};
use serde_json::Value;

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test-fixtures/cache-0.8.1");
const REGISTRY: &str = "react-native-cache-video";
const INDEX: &str = "rncv-core-index.json";
const LOOSE: [&str; 2] = [
    "react-native-cache-video-v1.mp4",
    "react-native-cache-video-v2.ts",
];

const MOVIE: &str = "https://cdn.example.com/video/movie.mp4";
const HLS: &str = "https://cdn.example.com/hls/index.m3u8";
const GONE: &str = "https://cdn.example.com/video/gone.mp4";
/// A file that is on disk and that neither the index nor the registry names.
const UNLISTED: &str = "https://cdn.example.com/video/unlisted.mp4";

/// Which of the two 0.8.1 records the folder holds: the core's index, or only
/// the JavaScript registry.
#[derive(Clone, Copy, Debug)]
enum Left {
    Index,
    Registry,
}

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(Path::new(FIXTURE).join(name)).unwrap_or_else(|error| panic!("{name}: {error}"))
}

/// The name of the file that caches `address`.
fn name_of(app: &App, address: &str) -> String {
    let file = app.folder.file(address);
    file.file_name().unwrap().to_str().unwrap().to_string()
}

/// The stored playlist, as long as the index says it is.
fn playlist() -> String {
    let lines = "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nseg0.ts\n#EXTINF:1,\nseg1.ts\n";
    let end = "#EXT-X-ENDLIST\n";
    let padding = "x".repeat(96 - lines.len() - end.len() - 2);
    format!("{lines}#{padding}\n{end}")
}

/// Fills the folder: the records, the loose files and every video but the one
/// whose file 0.8.1 had lost.
fn fill(app: &App, left: Left) {
    let folder = &app.folder;
    let write = |name: &str, body: &[u8]| std::fs::write(folder.0.join(name), body).unwrap();
    write(REGISTRY, &fixture("js-registry.json"));
    if matches!(left, Left::Index) {
        write(INDEX, &fixture(INDEX));
    }
    for name in LOOSE {
        write(name, &fixture(name));
    }
    let file = |address: &str| folder.file(address);
    std::fs::write(file(MOVIE), [b'm'; 512]).unwrap();
    std::fs::write(file(HLS), playlist()).unwrap();
    for segment in ["seg0.ts", "seg1.ts"] {
        let address = HLS.replace("index.m3u8", segment);
        std::fs::write(file(&address), [b's'; 188]).unwrap();
    }
    std::fs::write(file(UNLISTED), [b'u'; 64]).unwrap();
}

/// Opens the folder as the app does, and gives the codes of what it was told.
fn open(app: &App) -> Vec<String> {
    let folder = CString::new(app.folder.0.to_str().unwrap()).unwrap();
    // SAFETY: the text outlives the call.
    let started = answered(unsafe { rncv_core_index_start(folder.as_ptr(), 0, 0.0, 1) });
    assert_eq!(started["code"], 0, "{started}");
    let notices = started["notices"].as_array().unwrap();
    notices
        .iter()
        .map(|notice| notice["code"].as_str().unwrap().to_string())
        .collect()
}

/// The indexed videos, without when they were last used.
fn videos() -> Vec<Value> {
    let dump = answered(rncv_core_index_dump());
    let mut entries = dump["entries"].as_array().unwrap().clone();
    for entry in &mut entries {
        entry.as_object_mut().unwrap().remove("lastAccess");
    }
    entries.sort_by_key(|entry| entry["key"].to_string());
    entries
}

fn listed(name: &str) -> Option<Value> {
    videos().into_iter().find(|video| video["key"] == name)
}

/// A caching server whose origins are all out of reach.
fn offline(app: &App) -> Server {
    let guard = Guard {
        allows: |_| false,
        lookup: |_| Err(io::ErrorKind::NotFound.into()),
    };
    let origin = Origin::guarded_by(|| true, Duration::from_secs(5), guard).unwrap();
    let cache = Cache {
        folder: app.folder.0.clone(),
        denylist: denylist(),
    };
    Server::caching(0, origin, cache).unwrap()
}

fn played(port: u16, address: &str) -> Vec<u8> {
    let (status, body) = Player::get(port, address).whole();
    assert_eq!(status, 200, "{address}");
    body
}

/// Lookup and playback give each video 0.8.1 kept.
fn assert_serves_the_kept_videos(app: &App) {
    for (address, bytes) in [(MOVIE, 512), (HLS, 96)] {
        let answer = app.lookup(address);
        assert_eq!(answer["cached"], true, "{address}: {answer}");
        assert_eq!(answer["bytes"], bytes, "{address}");
    }
    let server = offline(app);
    assert_eq!(played(server.port(), MOVIE), [b'm'; 512]);
    let segments = common::addresses(server.port(), HLS);
    assert_eq!(segments.len(), 2, "{segments:?}");
    for segment in segments {
        assert_eq!(
            common::follow(server.port(), &segment).whole().1,
            [b's'; 188]
        );
    }
}

#[test]
fn serves_each_video_the_old_version_kept() {
    for left in [Left::Index, Left::Registry] {
        let app = App::new();
        fill(&app, left);
        open(&app);
        assert_serves_the_kept_videos(&app);
    }
}

#[test]
fn serves_and_indexes_a_file_no_record_names() {
    for left in [Left::Index, Left::Registry] {
        let app = App::new();
        fill(&app, left);
        open(&app);
        for name in LOOSE.into_iter().chain([name_of(&app, UNLISTED).as_str()]) {
            let video = listed(name).unwrap_or_else(|| panic!("{left:?}: {name} not indexed"));
            assert_eq!(video["loose"], true, "{name}: {video}");
        }
        assert_eq!(app.lookup(UNLISTED)["cached"], true);
        assert_eq!(played(offline(&app).port(), UNLISTED), [b'u'; 64]);
    }
}

#[test]
fn starts_on_a_registry_that_is_not_json_and_leaves_the_files() {
    let app = App::new();
    fill(&app, Left::Registry);
    std::fs::write(app.folder.0.join(REGISTRY), b"{not json").unwrap();
    let before = app.folder.names().len();
    open(&app);
    for name in LOOSE {
        assert!(app.folder.exists(name), "{name}");
    }
    assert!(
        app.folder.names().len() >= before,
        "{:?}",
        app.folder.names()
    );
    assert_eq!(app.lookup(MOVIE)["cached"], true);
    assert_eq!(played(offline(&app).port(), MOVIE), [b'm'; 512]);
}

#[test]
fn opens_a_second_time_with_the_same_videos() {
    let app = App::new();
    fill(&app, Left::Registry);
    open(&app);
    // A use counted since the registry was carried over must survive.
    assert_eq!(app.lookup(MOVIE)["cached"], true);
    let first = videos();
    rncv_core_index_stop();
    let notices = open(&app);
    assert_eq!(videos(), first, "{notices:?}");
    assert_eq!(notices, Vec::<String>::new());
    assert_serves_the_kept_videos(&app);
}

#[test]
fn drops_a_video_whose_file_is_missing() {
    for left in [Left::Index, Left::Registry] {
        let app = App::new();
        fill(&app, left);
        let notices = open(&app);
        assert_eq!(notices, Vec::<String>::new(), "{left:?}");
        assert_eq!(listed(&name_of(&app, GONE)), None, "{left:?}");
        assert!(listed(&name_of(&app, MOVIE)).is_some(), "{left:?}");
        let answer = app.lookup(GONE);
        assert_eq!(
            (&answer["code"], &answer["cached"]),
            (&0.into(), &false.into())
        );
    }
}
