//! A range of an MP4 is answered as soon as its bytes are there, while the rest
//! of the file is still downloading.

mod common;

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;

use common::{caching, eventually, gate, proxied, settle, wait_at, Folder, Player, Upstream};
use rncv_core::server::Server;

const LENGTH: usize = 100_000;
/// What the origin sends before it waits: a tenth.
const FIRST: usize = LENGTH / 10;

fn bytes(from: usize, to: usize) -> Vec<u8> {
    (from..to).map(|at| (at % 251) as u8).collect()
}

/// A server with one video of which only the first tenth has arrived.
struct Held {
    server: Server,
    folder: Folder,
    origin: Upstream,
    address: String,
    open: Sender<()>,
    /// Set once the origin went on.
    released: Arc<AtomicBool>,
}

/// `said` gives the length in a header; else the body comes in chunks. With
/// `fails`, the origin drops the connection where it would have gone on.
fn held(said: bool, fails: bool) -> Held {
    let (open, closed) = gate();
    let released = Arc::new(AtomicBool::new(false));
    let went_on = Arc::clone(&released);
    let origin = Upstream::new(move |_, stream| {
        let head = if said {
            format!("Content-Length: {LENGTH}")
        } else {
            "Transfer-Encoding: chunked".to_string()
        };
        let _ = write!(stream, "HTTP/1.1 200 OK\r\n{head}\r\n\r\n");
        let mut send = |from: usize, to: usize| {
            if said {
                let _ = stream.write_all(&bytes(from, to));
            } else {
                let _ = write!(stream, "{:x}\r\n", to - from);
                let _ = stream.write_all(&bytes(from, to));
                let _ = stream.write_all(b"\r\n");
            }
        };
        send(0, FIRST);
        wait_at(&closed);
        went_on.store(true, Ordering::SeqCst);
        if !fails {
            send(FIRST, LENGTH);
            if !said {
                let _ = stream.write_all(b"0\r\n\r\n");
            }
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/clip.mp4");
    Held {
        server,
        folder,
        origin,
        address,
        open,
        released,
    }
}

struct Answer {
    status: u16,
    content_range: Option<String>,
    body: Vec<u8>,
    complete: bool,
}

fn ask(port: u16, address: &str, range: &str) -> Answer {
    let header = format!("Range: {range}\r\n");
    let mut player = Player::ask(port, "GET", &proxied(address), &header);
    let status = player.status();
    let content_range = player.header("content-range").map(String::from);
    let (body, complete) = player.finish();
    Answer {
        status,
        content_range,
        body,
        complete,
    }
}

impl Held {
    fn ask(&self, range: &str) -> Answer {
        ask(self.server.port(), &self.address, range)
    }

    /// The same from another thread, for a range that has to wait.
    fn waiting(&self, range: &'static str) -> std::thread::JoinHandle<Answer> {
        let (port, address) = (self.server.port(), self.address.clone());
        std::thread::spawn(move || ask(port, &address, range))
    }

    /// That the answer came while the origin was still waiting.
    fn assert_still_downloading(&self) {
        assert!(!self.released.load(Ordering::SeqCst), "the origin went on");
        assert!(!self.folder.file(&self.address).exists());
    }
}

fn assert_part(answer: &Answer, from: usize, to: usize) {
    assert_eq!(answer.status, 206);
    let range = format!("bytes {from}-{to}/{LENGTH}");
    assert_eq!(answer.content_range.as_deref(), Some(range.as_str()));
    assert!(answer.complete, "short transfer");
    assert!(answer.body == bytes(from, to + 1), "wrong bytes");
}

#[test]
fn answers_a_range_with_its_bytes_while_a_tenth_has_arrived() {
    let held = held(true, false);

    let answer = held.ask("bytes=1000-1999");

    assert_part(&answer, 1000, 1999);
    held.assert_still_downloading();
    held.open.send(()).unwrap();
    eventually("the file", || held.folder.file(&held.address).is_file());
    assert_eq!(held.origin.requests(), 1);
}

#[test]
fn answers_the_first_byte_the_last_byte_and_an_open_range() {
    let held = held(true, false);

    let first = held.ask("bytes=0-0");
    held.assert_still_downloading();
    let last = held.waiting("bytes=99999-99999");
    let suffix = held.waiting("bytes=-1");
    let open = "Range: bytes=500-\r\n";
    let mut rest = Player::ask(held.server.port(), "GET", &proxied(&held.address), open);
    rest.read_at_least(FIRST - 500);
    held.assert_still_downloading();
    held.open.send(()).unwrap();

    assert_part(&first, 0, 0);
    assert_part(&last.join().unwrap(), LENGTH - 1, LENGTH - 1);
    assert_part(&suffix.join().unwrap(), LENGTH - 1, LENGTH - 1);
    assert_eq!(rest.status(), 206);
    assert_eq!(rest.header("content-range"), Some("bytes 500-99999/100000"));
    let (body, complete) = rest.finish();
    assert!(complete);
    assert!(body == bytes(500, LENGTH));
    assert_eq!(held.origin.requests(), 1);
}

#[test]
fn answers_416_for_a_range_at_or_past_the_length() {
    let held = held(true, false);

    for range in ["bytes=100000-", "bytes=100001-100002", "bytes=-0"] {
        let answer = held.ask(range);
        assert_eq!(answer.status, 416, "{range}");
        assert_eq!(answer.content_range.as_deref(), Some("bytes */100000"));
    }
    held.assert_still_downloading();
    held.open.send(()).unwrap();
}

#[test]
fn waits_for_a_range_that_has_not_arrived_and_then_carries_it() {
    let held = held(true, false);

    let answer = held.waiting("bytes=50000-50999");
    settle();
    assert!(!answer.is_finished(), "answered without the bytes");
    held.open.send(()).unwrap();

    assert_part(&answer.join().unwrap(), 50000, 50999);
    assert_eq!(held.origin.requests(), 1);
}

#[test]
fn waits_for_the_end_when_the_length_was_never_said() {
    let held = held(false, false);

    let answer = held.waiting("bytes=1000-1999");
    settle();
    assert!(!answer.is_finished(), "answered without a length");
    held.open.send(()).unwrap();

    assert_part(&answer.join().unwrap(), 1000, 1999);
    assert_eq!(held.origin.requests(), 1);
}

#[test]
fn ends_a_waiting_range_with_an_error_when_the_download_fails() {
    for said in [true, false] {
        let held = held(said, true);
        let answer = held.waiting("bytes=50000-50999");
        settle();
        held.open.send(()).unwrap();

        let answer = answer.join().unwrap();

        assert_eq!(answer.status, 502, "said {said}");
        assert_eq!(answer.content_range, None);
        assert!(!answer.body.contains(&0), "zeros were sent");
        settle();
        assert_eq!(held.folder.names(), Vec::<String>::new());
    }
}

#[test]
fn cuts_a_range_that_had_begun_when_the_download_fails() {
    let held = held(true, true);
    let header = "Range: bytes=9000-20000\r\n";
    let target = proxied(&held.address);
    let mut player = Player::ask(held.server.port(), "GET", &target, header);
    player.read_at_least(FIRST - 9000);
    assert_eq!(player.status(), 206);
    held.open.send(()).unwrap();

    let (body, complete) = player.finish();

    assert!(!complete, "a short answer passed for whole");
    assert!(body == bytes(9000, FIRST), "bytes that never arrived");
    settle();
    assert_eq!(held.folder.names(), Vec::<String>::new());
}
