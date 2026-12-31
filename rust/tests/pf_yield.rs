//! Prefetch yields to the player: while a player waits for an origin, no file of
//! the window is started.

mod common;

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::videos::{mapped, App, BODY};
use common::{eventually, respond, send_held, settle, Player, Upstream};

/// What prefetch is given to fetch.
const WAITING: &str = "/later.mp4";

/// An origin where `/a.mp4`, `/a.ts` and `/b.mp4` stop half way until their gate
/// opens, `/cut.mp4` does and then ends short, and `/no.mp4` is refused.
struct Origin {
    server: Upstream,
    a: Arc<AtomicBool>,
    b: Arc<AtomicBool>,
}

impl Origin {
    fn new() -> Self {
        let (a, b) = (Arc::default(), Arc::default());
        let gates: (Arc<AtomicBool>, Arc<AtomicBool>) = (Arc::clone(&a), Arc::clone(&b));
        let server = mapped(2, move |path, stream| match path {
            "/a.mp4" | "/a.ts" => {
                send_held(stream, &BODY, &gates.0);
                true
            }
            "/b.mp4" => {
                send_held(stream, &BODY, &gates.1);
                true
            }
            "/cut.mp4" => {
                // Says its whole length and hangs up half way.
                let head = "HTTP/1.1 200 X\r\nContent-Length: 2000\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&BODY[..1000]);
                while !gates.0.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                true
            }
            "/no.mp4" => {
                respond(stream, 403, "", b"no");
                true
            }
            _ => false,
        });
        Self { server, a, b }
    }

    fn url(&self, path: &str) -> String {
        self.server.url(path)
    }

    /// A player that has the first half of `path`.
    fn playing(&self, app: &App, path: &str) -> Player {
        let mut player = Player::get(app.port, &self.url(path));
        player.read_at_least(BODY.len() / 2);
        player
    }

    fn prefetch_is_asked(&self) -> bool {
        self.server.asked(WAITING) > 0
    }

    /// The window is set, and the origin still sees no request of prefetch.
    fn holds_prefetch_back(&self, app: &App) {
        app.window(&[self.url(WAITING)]);
        settle();
        assert!(!self.prefetch_is_asked(), "{:?}", self.server.paths());
    }

    fn prefetches(&self, app: &App) {
        eventually("prefetch to go on", || self.prefetch_is_asked());
        let status = app.idle();
        assert_eq!(status["done"], 1, "{status}");
    }
}

fn open(gate: &AtomicBool) {
    gate.store(true, Ordering::SeqCst);
}

#[test]
fn waits_until_the_player_request_is_finished() {
    let app = App::new();
    let origin = Origin::new();
    let player = origin.playing(&app, "/a.mp4");
    origin.holds_prefetch_back(&app);
    open(&origin.a);
    assert_eq!(player.whole(), (200, BODY.to_vec()));
    origin.prefetches(&app);
}

#[test]
fn waits_while_a_request_passed_straight_to_the_origin_is_read() {
    let app = App::new();
    let origin = Origin::new();
    // An open range of a segment is the origin's to answer; nothing is kept.
    let target = common::proxied(&origin.url("/a.ts"));
    let mut player = Player::ask(app.port, "GET", &target, "Range: bytes=0-\r\n");
    player.read_at_least(BODY.len() / 2);
    origin.holds_prefetch_back(&app);
    open(&origin.a);
    let (body, complete) = player.finish();
    assert!(complete && body == BODY);
    origin.prefetches(&app);
}

#[test]
fn waits_for_the_last_of_two_player_requests() {
    let app = App::new();
    let origin = Origin::new();
    let first = origin.playing(&app, "/a.mp4");
    let second = origin.playing(&app, "/b.mp4");
    origin.holds_prefetch_back(&app);
    open(&origin.a);
    assert_eq!(first.whole().0, 200);
    settle();
    assert!(!origin.prefetch_is_asked(), "one player still waits");
    open(&origin.b);
    assert_eq!(second.whole().0, 200);
    origin.prefetches(&app);
}

#[test]
fn is_not_held_by_a_request_that_was_refused() {
    let app = App::new();
    let origin = Origin::new();
    assert_eq!(Player::get(app.port, &origin.url("/no.mp4")).whole().0, 403);
    app.window(&[origin.url(WAITING)]);
    origin.prefetches(&app);
}

#[test]
fn waits_for_a_download_whose_player_left_and_goes_on_when_it_ends() {
    let app = App::new();
    let origin = Origin::new();
    drop(origin.playing(&app, "/a.mp4"));
    origin.holds_prefetch_back(&app);
    open(&origin.a);
    origin.prefetches(&app);
    eventually("the video the player left to be kept", || {
        app.folder.file(&origin.url("/a.mp4")).exists()
    });
}

#[test]
fn goes_on_after_the_player_download_failed() {
    let app = App::new();
    let origin = Origin::new();
    let player = origin.playing(&app, "/cut.mp4");
    origin.holds_prefetch_back(&app);
    open(&origin.a);
    assert!(!player.finish().1, "the download failed");
    origin.prefetches(&app);
}
