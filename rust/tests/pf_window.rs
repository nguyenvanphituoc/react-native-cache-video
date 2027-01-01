//! The prefetch window: the first segments of each video in it, and the work for
//! a video that leaves it. The calls are those of the C interface.

mod common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Once};

use common::videos::{answered, call, mapped, App, BODY};
use common::{eventually, respond, send_held, settle, Player, Upstream};
use rncv_core::ios::{rncv_core_prefetch_segment_count, rncv_core_stop};

/// Videos of five segments, each in its own folder.
fn five() -> Upstream {
    mapped(5, |_, _| false)
}

fn videos(origin: &Upstream, names: &[&str]) -> Vec<String> {
    names
        .iter()
        .map(|name| origin.url(&format!("/{name}/index.m3u8")))
        .collect()
}

/// The requests for the video `name`, sorted: they arrive in any order.
fn asked_of(origin: &Upstream, name: &str) -> Vec<String> {
    let folder = format!("/{name}/");
    let mut paths: Vec<String> = origin
        .paths()
        .iter()
        .filter_map(|path| path.strip_prefix(&folder).map(String::from))
        .collect();
    paths.sort();
    paths
}

/// The playlist, the map and the first `count` segments.
fn first(count: usize) -> Vec<String> {
    let mut paths = vec!["index.m3u8".to_string(), "init.mp4".to_string()];
    paths.extend((0..count).map(|n| format!("seg{n}.m4s")));
    paths.sort();
    paths
}

/// Videos of which every file but a playlist stops half way until `open` is
/// set; `dropped` counts those the core gave up on, `waiting` those that stop.
struct Held {
    origin: Upstream,
    open: Arc<AtomicBool>,
    dropped: Arc<AtomicUsize>,
    waiting: Arc<AtomicUsize>,
}

impl Held {
    /// Only the paths that start with `stopped` are held.
    fn under(stopped: &'static str) -> Self {
        let open = Arc::new(AtomicBool::new(false));
        let dropped = Arc::new(AtomicUsize::new(0));
        let waiting = Arc::new(AtomicUsize::new(0));
        let (gate, lost, held) = (
            Arc::clone(&open),
            Arc::clone(&dropped),
            Arc::clone(&waiting),
        );
        let origin = mapped(5, move |path, stream| {
            if !path.starts_with(stopped) || path.ends_with(".m3u8") {
                return false;
            }
            held.fetch_add(1, Ordering::SeqCst);
            if !send_held(stream, &BODY, &gate) {
                lost.fetch_add(1, Ordering::SeqCst);
            }
            true
        });
        Self {
            origin,
            open,
            dropped,
            waiting,
        }
    }

    fn open(&self) {
        self.open.store(true, Ordering::SeqCst);
    }

    fn wait_for(&self, held: usize) {
        eventually("the files to be on their way", || {
            self.waiting.load(Ordering::SeqCst) == held
        });
    }

    fn dropped(&self) -> usize {
        self.dropped.load(Ordering::SeqCst)
    }
}

/// The files the cache holds for `addresses`.
fn kept(app: &App, origin: &Upstream, name: &str, files: &[String]) -> usize {
    files
        .iter()
        .filter(|file| {
            let address = origin.url(&format!("/{name}/{file}"));
            app.folder.file(&address).exists()
        })
        .count()
}

#[test]
fn fetches_the_playlist_the_map_and_three_segments_of_each_video() {
    let app = App::new();
    let origin = five();
    app.window(&videos(&origin, &["a", "b"]));
    let status = app.idle();
    assert_eq!((&status["done"], &status["failed"]), (&2.into(), &0.into()));
    for name in ["a", "b"] {
        assert_eq!(asked_of(&origin, name), first(3), "{name}");
        assert_eq!(kept(&app, &origin, name, &first(3)), 5, "{name}");
    }
}

#[test]
fn fetches_as_many_segments_as_the_count_says() {
    let app = App::new();
    let origin = five();
    for (name, count, segments) in [("a", "0", 0), ("b", "1", 1), ("c", "50", 5)] {
        let answer = call(rncv_core_prefetch_segment_count, count);
        assert_eq!(answer["code"], 0, "{answer}");
        app.window(&videos(&origin, &[name]));
        app.idle();
        assert_eq!(asked_of(&origin, name), first(segments), "count {count}");
    }
}

#[test]
fn refuses_a_count_that_is_no_whole_number_and_keeps_the_old_one() {
    let app = App::new();
    let origin = five();
    assert_eq!(call(rncv_core_prefetch_segment_count, "2")["code"], 0);
    for count in ["-1", "1.5", "three", "", "NaN"] {
        let answer = call(rncv_core_prefetch_segment_count, count);
        assert_eq!(answer["code"], -1, "{count}: {answer}");
        assert_eq!(answer["field"], "prefetch.segmentCount", "{count}");
    }
    // SAFETY: null is one of the values the entry point takes.
    let answer = answered(unsafe { rncv_core_prefetch_segment_count(std::ptr::null()) });
    assert_eq!(answer["code"], -1, "{answer}");
    app.window(&videos(&origin, &["a"]));
    app.idle();
    assert_eq!(asked_of(&origin, "a"), first(2));
}

#[test]
fn takes_only_the_first_variant_of_a_master_playlist() {
    let app = App::new();
    let origin = five();
    app.window(&[origin.url("/a/master.m3u8")]);
    app.idle();
    let mut expected = vec!["master.m3u8".to_string()];
    expected.extend(first(3).iter().map(|file| format!("low/{file}")));
    expected.sort();
    assert_eq!(asked_of(&origin, "a"), expected);
}

#[test]
fn goes_on_after_a_segment_that_fails() {
    let app = App::new();
    let origin = mapped(5, |path, stream| {
        let fails = path == "/a/seg1.m4s";
        if fails {
            respond(stream, 500, "", b"no");
        }
        fails
    });
    app.window(&videos(&origin, &["a", "b"]));
    let status = app.idle();
    assert_eq!((&status["done"], &status["failed"]), (&1.into(), &1.into()));
    assert_eq!(asked_of(&origin, "a"), first(3));
    assert_eq!(asked_of(&origin, "b"), first(3));
    assert_eq!(
        kept(&app, &origin, "a", &first(3)),
        4,
        "all but the failed one"
    );
    assert_eq!(kept(&app, &origin, "b", &first(3)), 5);
}

#[test]
fn stops_a_video_that_leaves_the_window_and_starts_the_new_one() {
    let app = App::new();
    let held = Held::under("/a/");
    let origin = &held.origin;
    app.window(&videos(origin, &["a", "b"]));
    // The map and the three segments of `a`, at once.
    held.wait_for(4);
    app.window(&videos(origin, &["c"]));
    eventually("the downloads of `a` to stop", || held.dropped() == 4);
    app.idle();
    assert_eq!(asked_of(origin, "c"), first(3));
    assert_eq!(asked_of(origin, "b"), Vec::<String>::new());
    eventually("no half file", || app.no_part_file());
    assert_eq!(kept(&app, origin, "a", &first(3)[1..]), 0);
}

#[test]
fn changes_nothing_for_the_same_window_and_cancels_all_for_an_empty_one() {
    let app = App::new();
    let held = Held::under("/a/");
    let origin = &held.origin;
    let window = videos(origin, &["a", "b"]);
    app.window(&window);
    held.wait_for(4);
    app.window(&window);
    settle();
    assert_eq!(held.dropped(), 0, "the same window stops nothing");
    assert_eq!(origin.asked("/a/"), 5, "and starts nothing again");
    assert_eq!(app.status()["active"], 1);

    app.window(&[]);
    eventually("the downloads to stop", || held.dropped() == 4);
    let status = app.idle();
    assert_eq!(status["done"], 0, "{status}");
    settle();
    assert_eq!(origin.asked("/b/"), 0);
    eventually("no half file", || app.no_part_file());
}

#[test]
fn fetches_an_address_given_twice_once() {
    let app = App::new();
    let origin = five();
    app.window(&videos(&origin, &["a", "a"]));
    let status = app.idle();
    assert_eq!(status["done"], 1, "{status}");
    assert_eq!(asked_of(&origin, "a"), first(3));
}

#[test]
fn keeps_downloading_what_a_player_reads_after_it_left_the_window() {
    let app = App::new();
    let open = Arc::new(AtomicBool::new(false));
    let gate = Arc::clone(&open);
    let origin = mapped(5, move |path, stream| {
        let held = path == "/a.mp4";
        if held {
            send_held(stream, &BODY, &gate);
        }
        held
    });
    let address = origin.url("/a.mp4");
    app.window(std::slice::from_ref(&address));
    eventually("the video to be asked", || origin.requests() == 1);
    let mut player = Player::get(app.port, &address);
    player.read_at_least(BODY.len() / 2);

    app.window(&videos(&origin, &["c"]));
    settle();
    open.store(true, Ordering::SeqCst);
    let (body, complete) = player.finish();
    assert!(complete && body == BODY, "{} bytes", body.len());
    eventually("the video to be kept", || {
        app.folder.file(&address).exists()
    });
    assert_eq!(origin.asked("/a.mp4"), 1);
}

/// The panics of the server's own threads.
fn server_panics() -> usize {
    static COUNT: AtomicUsize = AtomicUsize::new(0);
    static HOOK: Once = Once::new();
    HOOK.call_once(|| {
        let report = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |panic| {
            if std::thread::current().name() == Some("rncv-core") {
                COUNT.fetch_add(1, Ordering::SeqCst);
            }
            report(panic);
        }));
    });
    COUNT.load(Ordering::SeqCst)
}

#[test]
fn leaves_no_half_file_when_the_server_stops_in_the_middle() {
    let app = App::new();
    let before = server_panics();
    let held = Held::under("/a/");
    app.window(&videos(&held.origin, &["a"]));
    held.wait_for(4);
    eventually("the half files", || !app.no_part_file());

    rncv_core_stop();
    eventually("no half file", || app.no_part_file());
    held.open();
    settle();
    assert_eq!(kept(&app, &held.origin, "a", &first(3)[1..]), 0);
    assert_eq!(server_panics(), before);
}
