//! The kinds of video that are cached: HLS, MP4, M4V and MOV. Anything else is
//! refused with its reason, at the proxy and at the C interface.

mod common;

use common::videos::{mapped, App, BODY};
use common::{eventually, settle, Player, Upstream};

const REASON: &str = "rncv-core: unsupported format";
const UNSUPPORTED: [&str; 4] = ["/a.webm", "/a.avi", "/a.wmv", "/clip"];

fn origin() -> Upstream {
    mapped(2, |_, _| false)
}

/// Plays `address` and waits until it is cached.
fn play(app: &App, address: &str) {
    assert_eq!(Player::get(app.port, address).whole().0, 200, "{address}");
    eventually("the video to be kept", || {
        app.lookup(address)["cached"] == true
    });
}

/// The proxy and the lookup both refuse `address`, naming the reason.
fn assert_unsupported(app: &App, address: &str) {
    let (status, body) = Player::get(app.port, address).whole();
    assert_eq!((status, &body[..]), (415, REASON.as_bytes()), "{address}");
    for answer in [app.lookup(address), app.remove(address)] {
        assert_eq!(answer["code"], -12, "{address}: {answer}");
        assert_eq!(answer["reason"], REASON, "{address}");
    }
}

#[test]
fn caches_one_video_of_each_kind() {
    let app = App::new();
    let origin = origin();
    for path in ["/a.mp4", "/b.m4v", "/c.mov", "/d/index.m3u8"] {
        play(&app, &origin.url(path));
    }
    let mut movie = Player::get(app.port, &origin.url("/c.mov"));
    assert_eq!(movie.status(), 200);
    assert_eq!(movie.header("content-type"), Some("video/quicktime"));
    assert_eq!(origin.asked("/c.mov"), 1, "served from the cache");
}

#[test]
fn reads_the_kind_from_the_path_not_the_query() {
    let app = App::new();
    let origin = origin();
    play(&app, &origin.url("/a.MOV"));
    play(&app, &origin.url("/b.mp4?sig=1"));
    assert_unsupported(&app, &origin.url("/clip?file=c.mp4"));
    settle();
    assert_eq!(origin.requests(), 2, "{:?}", origin.paths());
}

#[test]
fn refuses_other_kinds_as_unsupported() {
    let app = App::new();
    let origin = origin();
    for path in UNSUPPORTED {
        assert_unsupported(&app, &origin.url(path));
    }
    let addresses: Vec<String> = UNSUPPORTED.iter().map(|path| origin.url(path)).collect();
    app.window(&addresses[..3]);
    let status = app.idle();
    assert_eq!((&status["done"], &status["failed"]), (&0.into(), &3.into()));
    settle();
    assert_eq!(origin.requests(), 0, "{:?}", origin.paths());
}

#[test]
fn refuses_the_same_way_twice_and_stores_nothing() {
    let app = App::new();
    let origin = origin();
    let address = origin.url("/a.webm");
    assert_unsupported(&app, &address);
    assert_unsupported(&app, &address);
    settle();
    assert_eq!(origin.requests(), 0);
    assert_eq!(app.folder.names(), Vec::<String>::new());
}

#[test]
fn keeps_nothing_of_a_video_the_origin_does_not_have() {
    let app = App::new();
    let origin = Upstream::serving(404, &BODY);
    let address = origin.url("/a.mov");
    assert_eq!(Player::get(app.port, &address).whole().0, 404);
    settle();
    assert_eq!(app.folder.names(), Vec::<String>::new());
    assert_eq!(app.lookup(&address)["cached"], false);
}
