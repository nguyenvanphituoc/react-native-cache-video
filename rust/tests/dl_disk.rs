//! A download lives in its file, not in memory: one download serves every
//! reader, however late, slow or gone, and a kept file is served from disk.

mod common;

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

use common::videos::{halved, head, holds, kept, pattern, patterned, read_checked, send, unsaid};
use common::{caching, denylist, eventually, gate, proxied, settle, wait_at};
use common::{respond, Folder, Player, Upstream};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

const MIB: usize = 1024 * 1024;
const LARGE: usize = 40 * MIB;
/// Far under the body, far over what the pieces in flight need.
const BOUND: usize = 16 * MIB;

/// The heap in use and the most it has been, of this test program.
struct Counting;
static IN_USE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

// SAFETY: every call is passed to the system allocator unchanged.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let now = IN_USE.fetch_add(layout.size(), Ordering::SeqCst) + layout.size();
        PEAK.fetch_max(now, Ordering::SeqCst);
        System.alloc(layout)
    }

    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        IN_USE.fetch_sub(layout.size(), Ordering::SeqCst);
        System.dealloc(pointer, layout)
    }
}

#[global_allocator]
static HEAP: Counting = Counting;

/// The tests of this file take turns: the heap is measured.
fn alone() -> MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// How far the heap rose over where it stood when `from_here` was called.
struct Rise(usize);

impl Rise {
    fn from_here() -> Self {
        let now = IN_USE.load(Ordering::SeqCst);
        PEAK.store(now, Ordering::SeqCst);
        Self(now)
    }

    fn peak(&self) -> usize {
        PEAK.load(Ordering::SeqCst).saturating_sub(self.0)
    }
}

#[test]
fn holds_no_copy_of_the_body_for_a_reader_that_does_not_read() {
    let _turn = alone();
    let upstream = patterned(LARGE);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let rise = Rise::from_here();
    let player = Player::get(server.port(), &address);
    kept(&folder.file(&address), LARGE);
    settle();
    let peak = rise.peak();

    assert!(peak < BOUND, "the heap rose by {peak} bytes");
    assert!(holds(&folder.file(&address), LARGE));
    read_checked(player, 200, LARGE, 0);
}

#[test]
fn keeps_memory_bounded_for_a_body_of_no_declared_length() {
    let _turn = alone();
    let upstream = unsaid(LARGE);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/seg.ts");

    let rise = Rise::from_here();
    let _player = Player::get(server.port(), &address);
    kept(&folder.file(&address), LARGE);
    settle();
    let peak = rise.peak();

    assert!(peak < BOUND, "the heap rose by {peak} bytes");
    assert!(holds(&folder.file(&address), LARGE));
}

#[test]
fn serves_a_complete_file_from_disk_with_no_second_request() {
    let _turn = alone();
    let upstream = patterned(2 * MIB);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    read_checked(Player::get(server.port(), &address), 200, 2 * MIB, 0);
    kept(&folder.file(&address), 2 * MIB);
    let (status, body) = Player::get(server.port(), &address).whole();

    assert_eq!(status, 200);
    assert!(body == pattern(0, 2 * MIB));
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn refuses_or_cuts_a_body_over_the_limit_and_keeps_no_file() {
    let _turn = alone();
    let folder = Folder::new();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    let limited = Origin::platform().unwrap().with_file_limit(MIB as u64 - 1);
    let server = Server::caching(0, limited, cache).unwrap();

    let said = patterned(MIB);
    let (status, _) = Player::get(server.port(), &said.url("/said.mp4")).whole();
    assert_eq!(status, 502);

    let unsaid = unsaid(2 * MIB);
    let mut player = Player::get(server.port(), &unsaid.url("/unsaid.mp4"));
    assert_eq!(player.status(), 200);
    let (body, complete) = player.finish();
    assert!(!complete);
    assert!(body.len() < MIB);
    let target = proxied(&unsaid.url("/ranged.mp4"));
    let mut ranged = Player::ask(server.port(), "GET", &target, "Range: bytes=0-\r\n");
    assert_eq!(ranged.status(), 502);

    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn downloads_once_for_two_readers_of_one_file_and_gives_both_every_byte() {
    let _turn = alone();
    let (upstream, open) = halved(2 * MIB);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let mut one = Player::get(server.port(), &address);
    let target = proxied(&address);
    let mut two = Player::ask(server.port(), "GET", &target, "Range: bytes=0-\r\n");
    one.read_at_least(MIB);
    two.read_at_least(MIB);
    open.send(()).unwrap();

    let (first, second) = (one.whole(), two.whole());
    assert_eq!((first.0, second.0), (200, 206));
    assert!(first.1 == pattern(0, 2 * MIB));
    assert!(second.1 == pattern(0, 2 * MIB));
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn gives_a_reader_that_joins_half_way_the_file_from_its_first_byte() {
    let _turn = alone();
    let (upstream, open) = halved(2 * MIB);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    one.read_at_least(MIB);
    let mut two = Player::get(server.port(), &address);
    two.read_at_least(MIB / 2);
    assert!(
        two.body[..MIB / 2] == pattern(0, MIB / 2),
        "not from byte 0"
    );
    open.send(()).unwrap();

    assert!(two.whole().1 == pattern(0, 2 * MIB));
    assert!(one.whole().1 == pattern(0, 2 * MIB));
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn completes_and_keeps_the_download_when_the_only_reader_leaves() {
    let _turn = alone();
    let (upstream, open) = halved(2 * MIB);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let mut player = Player::get(server.port(), &address);
    player.read_at_least(MIB);
    drop(player);
    settle();
    open.send(()).unwrap();

    kept(&folder.file(&address), 2 * MIB);
    assert!(holds(&folder.file(&address), 2 * MIB));
    assert_eq!(folder.names().len(), 1);
}

#[test]
fn gives_a_slow_reader_beside_a_fast_one_every_byte() {
    let _turn = alone();
    let upstream = patterned(LARGE);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let slow = Player::get(server.port(), &address);
    let fast = Player::get(server.port(), &address);
    let fast = std::thread::spawn(move || read_checked(fast, 200, LARGE, 0));
    read_checked(slow, 200, LARGE, 20);
    fast.join().unwrap();
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn ends_both_readers_short_and_keeps_nothing_when_the_origin_drops() {
    let _turn = alone();
    let (open, closed) = gate();
    let upstream = Upstream::new(move |_, stream| {
        head(stream, 2 * MIB);
        send(stream, 0, MIB);
        wait_at(&closed);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let mut one = Player::get(server.port(), &address);
    let mut two = Player::get(server.port(), &address);
    one.read_at_least(MIB / 2);
    two.read_at_least(MIB / 2);
    open.send(()).unwrap();

    for player in [one, two] {
        let (body, complete) = player.finish();
        assert!(!complete);
        assert!(body.len() <= MIB);
        assert!(body == pattern(0, body.len()));
    }
    eventually("no file left", || folder.names().is_empty());
    assert!(!folder.file(&address).exists());
    assert_eq!(upstream.requests(), 1);
}

/// A folder nothing can be written to, until the value is dropped. `None` for
/// a user the mode does not bind.
struct Sealed<'a>(&'a Folder);

impl<'a> Sealed<'a> {
    fn new(folder: &'a Folder) -> Option<Self> {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::Permissions::from_mode(0o555);
        std::fs::set_permissions(&folder.0, mode).unwrap();
        let sealed = Self(folder);
        std::fs::write(folder.0.join("probe"), b"x")
            .is_err()
            .then_some(sealed)
    }
}

impl Drop for Sealed<'_> {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::Permissions::from_mode(0o755);
        let _ = std::fs::set_permissions(&self.0 .0, mode);
    }
}

#[test]
fn holds_only_a_window_of_the_body_when_the_disk_takes_nothing() {
    let _turn = alone();
    let upstream = patterned(LARGE);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let Some(_sealed) = Sealed::new(&folder) else {
        return;
    };
    let address = upstream.url("/clip.mp4");

    let rise = Rise::from_here();
    read_checked(Player::get(server.port(), &address), 200, LARGE, 5);
    let peak = rise.peak();

    assert!(peak < BOUND, "the heap rose by {peak} bytes");
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn asks_the_origin_again_for_a_reader_too_late_for_the_window() {
    let _turn = alone();
    let (open, closed) = gate();
    let upstream = Upstream::new(move |_, stream| {
        head(stream, LARGE);
        send(stream, 0, LARGE - MIB);
        wait_at(&closed);
        send(stream, LARGE - MIB, LARGE);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let Some(_sealed) = Sealed::new(&folder) else {
        return;
    };
    let address = upstream.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    one.read_at_least(LARGE / 2);
    let two = Player::get(server.port(), &address);
    eventually("a request of its own", || upstream.requests() == 2);
    open.send(()).unwrap();
    open.send(()).unwrap();

    assert!(two.whole().1 == pattern(0, LARGE));
    assert!(one.whole().1 == pattern(0, LARGE));
}

#[test]
fn an_origin_that_refuses_is_passed_on_to_every_reader() {
    let _turn = alone();
    let upstream = Upstream::new(|_, stream| respond(stream, 404, "", b"gone"));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let target = proxied(&upstream.url("/clip.mp4"));

    for headers in ["", "Range: bytes=0-9\r\n"] {
        let mut player = Player::ask(server.port(), "GET", &target, headers);
        assert_eq!(player.status(), 404, "{headers:?}");
    }
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}
