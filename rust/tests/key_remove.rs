//! Removing a video by its address, through the C interface.

mod common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

use common::videos::{answered, call, mapped, App, BODY};
use common::{addresses, eventually, follow, send_held, settle, Player, Upstream};
use rncv_core::ios::{rncv_core_key_rules, rncv_core_lookup, rncv_core_remove_url};

/// Videos where `/live.mp4` stops half way until `open` is set; `dropped`
/// counts the times the core gave up on it.
struct Origin {
    server: Upstream,
    open: Arc<AtomicBool>,
    dropped: Arc<AtomicUsize>,
}

impl Origin {
    fn new() -> Self {
        let open = Arc::new(AtomicBool::new(false));
        let dropped = Arc::new(AtomicUsize::new(0));
        let (gate, lost) = (Arc::clone(&open), Arc::clone(&dropped));
        let server = mapped(2, move |path, stream| {
            let held = path == "/live.mp4";
            if held && !send_held(stream, &BODY, &gate) {
                lost.fetch_add(1, Ordering::SeqCst);
            }
            held
        });
        Self {
            server,
            open,
            dropped,
        }
    }

    fn url(&self, path: &str) -> String {
        self.server.url(path)
    }

    fn open(&self) {
        self.open.store(true, Ordering::SeqCst);
    }
}

fn play(app: &App, address: &str) {
    assert_eq!(Player::get(app.port, address).whole().0, 200, "{address}");
    eventually("the video to be kept", || {
        app.lookup(address)["cached"] == true
    });
}

/// Plays the HLS video at `address`: its playlist, map and two segments.
fn play_hls(app: &App, address: &str) {
    for listed in addresses(app.port, address) {
        assert_eq!(follow(app.port, &listed).whole().0, 200);
    }
    eventually("the files", || app.folder.names().len() >= 4);
}

fn removed(app: &App, address: &str) -> usize {
    let answer = app.remove(address);
    assert_eq!(answer["code"], 0, "{answer}");
    answer["removed"].as_array().unwrap().len()
}

#[test]
fn removes_every_file_of_a_video_named_with_another_signature() {
    let app = App::new();
    let origin = Origin::new();
    let rules = r#"[{"rule":"dropParams","params":["sig"]}]"#;
    assert_eq!(call(rncv_core_key_rules, rules)["code"], 0);
    let played = origin.url("/a/index.m3u8?sig=1");
    play_hls(&app, &played);
    assert_eq!(app.folder.names().len(), 4, "{:?}", app.folder.names());

    assert_eq!(removed(&app, &origin.url("/a/index.m3u8?sig=2")), 4);
    assert_eq!(app.folder.names(), Vec::<String>::new());
    assert_eq!(app.lookup(&played)["cached"], false);
}

/// After a restart of the app only the stored playlist says what is the video's.
#[test]
fn removes_the_files_of_a_video_an_earlier_run_left() {
    let app = App::new();
    let folder = "https://videos.test/earlier";
    let playlist = "#EXTM3U\n#EXTINF:1,\nseg0.ts\n#EXTINF:1,\nseg1.ts\n#EXT-X-ENDLIST\n";
    let address = format!("{folder}/index.m3u8");
    std::fs::write(app.folder.file(&address), playlist).unwrap();
    for segment in ["seg0.ts", "seg1.ts"] {
        let file = app.folder.file(&format!("{folder}/{segment}"));
        std::fs::write(file, BODY).unwrap();
    }
    assert_eq!(removed(&app, &address), 3);
    assert_eq!(app.folder.names(), Vec::<String>::new());
}

#[test]
fn removes_nothing_for_a_video_that_is_not_cached() {
    let app = App::new();
    let origin = Origin::new();
    play(&app, &origin.url("/b.mp4"));
    let before = app.folder.names();
    assert_eq!(removed(&app, &origin.url("/a.mp4")), 0);
    assert_eq!(removed(&app, &origin.url("/a/index.m3u8")), 0);
    assert_eq!(app.folder.names(), before);
}

#[test]
fn refuses_null_and_bytes_that_are_no_text() {
    let app = App::new();
    let origin = Origin::new();
    play(&app, &origin.url("/b.mp4"));
    for entry in [rncv_core_remove_url, rncv_core_lookup] {
        for pointer in [std::ptr::null(), c"\xff\xfe".as_ptr()] {
            // SAFETY: null and any NUL-terminated bytes are what they take.
            let answer = answered(unsafe { entry(pointer) });
            assert_eq!(answer["code"], -1, "{answer}");
        }
    }
    assert_eq!(app.folder.names().len(), 1);
}

#[test]
fn stops_the_download_of_a_video_removed_meanwhile() {
    let app = App::new();
    let origin = Origin::new();
    let address = origin.url("/live.mp4");
    let mut player = Player::get(app.port, &address);
    player.read_at_least(BODY.len() / 2);

    app.remove(&address);
    eventually("the download to stop", || {
        origin.dropped.load(Ordering::SeqCst) == 1
    });
    origin.open();
    assert!(!player.finish().1, "nothing more comes");
    settle();
    assert_eq!(app.folder.names(), Vec::<String>::new());
}

#[test]
fn leaves_the_video_that_is_playing_alone() {
    let app = App::new();
    let origin = Origin::new();
    let (playing, other) = (origin.url("/live.mp4"), origin.url("/b.mp4"));
    play(&app, &other);
    let mut player = Player::get(app.port, &playing);
    player.read_at_least(BODY.len() / 2);

    assert_eq!(removed(&app, &other), 1);
    settle();
    assert_eq!(origin.dropped.load(Ordering::SeqCst), 0);
    origin.open();
    assert_eq!(player.whole(), (200, BODY.to_vec()));
    eventually("the playing video to be kept", || {
        app.lookup(&playing)["cached"] == true
    });
    assert_eq!(app.lookup(&other)["cached"], false);
}
