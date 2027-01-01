//! Requests for one segment at the same time cause one origin download.

mod common;

use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::{caching, eventually, gate, respond, settle, wait_at, Folder, Player, Upstream};

/// An origin that sends `first` at once and `later` when the gate opens.
fn held(first: &'static [u8], later: &'static [u8]) -> (Upstream, std::sync::mpsc::Sender<()>) {
    let (open, closed) = gate();
    let origin = Upstream::new(move |_, stream| {
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
            first.len() + later.len()
        );
        stream.write_all(head.as_bytes()).unwrap();
        stream.write_all(first).unwrap();
        wait_at(&closed);
        let _ = stream.write_all(later);
    });
    (origin, open)
}

#[test]
fn downloads_once_for_two_requests_and_gives_both_every_byte() {
    let (origin, open) = held(b"first", b"later");
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    let mut two = Player::get(server.port(), &address);
    one.read_at_least(5);
    two.read_at_least(5);
    open.send(()).unwrap();

    assert_eq!(one.whole(), (200, b"firstlater".to_vec()));
    assert_eq!(two.whole(), (200, b"firstlater".to_vec()));
    assert_eq!(origin.requests(), 1);
}

#[test]
fn gives_a_request_that_arrives_near_the_end_the_whole_body() {
    let (origin, open) = held(b"all but the last byt", b"e");
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    one.read_at_least(20);
    let mut two = Player::get(server.port(), &address);
    two.read_at_least(20);
    open.send(()).unwrap();

    let expected = (200, b"all but the last byte".to_vec());
    assert_eq!(one.whole(), expected);
    assert_eq!(two.whole(), expected);
    assert_eq!(origin.requests(), 1);
}

#[test]
fn still_serves_the_second_player_when_the_first_leaves() {
    let (origin, open) = held(b"first", b"later");
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    one.read_at_least(5);
    let mut two = Player::get(server.port(), &address);
    two.read_at_least(5);
    drop(one);
    settle();
    open.send(()).unwrap();

    assert_eq!(two.whole(), (200, b"firstlater".to_vec()));
    assert_eq!(origin.requests(), 1);
}

#[test]
fn completes_and_keeps_the_one_download_when_no_reader_is_left() {
    // Enough to be written to the player that left, so that the server finds
    // out, while the last byte is still held back.
    const MIDDLE: usize = 4 * 1024 * 1024;
    let (open, closed) = gate();
    let origin = Upstream::new(move |_, stream| {
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", MIDDLE + 2);
        stream.write_all(head.as_bytes()).unwrap();
        stream.write_all(b"a").unwrap();
        wait_at(&closed);
        let _ = stream.write_all(&vec![b'b'; MIDDLE]);
        wait_at(&closed);
        let _ = stream.write_all(b"c");
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut only = Player::get(server.port(), &address);
    only.read_at_least(1);
    drop(only);
    open.send(()).unwrap();
    settle();
    open.send(()).unwrap();

    let file = folder.file(&address);
    eventually("the file to be kept", || file.exists());
    let (status, body) = Player::get(server.port(), &address).whole();
    assert_eq!((status, body.len()), (200, MIDDLE + 2));
    assert!(body == std::fs::read(&file).unwrap());
    assert_eq!(
        (body[0], body[MIDDLE], body[MIDDLE + 1]),
        (b'a', b'b', b'c')
    );
    assert_eq!(origin.requests(), 1);
}

#[test]
fn gives_both_the_error_of_a_failed_download_and_tries_again_later() {
    let (open, closed) = gate();
    let asked = Arc::new(AtomicUsize::new(0));
    let origin = Upstream::new(move |_, stream| {
        match asked.fetch_add(1, Ordering::SeqCst) {
            // an error status
            0 => {
                wait_at(&closed);
                respond(stream, 500, "", b"");
            }
            // a body that breaks off
            1 => {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nfirst")
                    .unwrap();
                wait_at(&closed);
            }
            _ => respond(stream, 200, "", b"firstlater"),
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut one = Player::get(server.port(), &address);
    let mut two = Player::get(server.port(), &address);
    settle();
    open.send(()).unwrap();
    assert_eq!((one.status(), two.status()), (500, 500));
    assert_eq!(origin.requests(), 1);

    let mut one = Player::get(server.port(), &address);
    one.read_at_least(5);
    let mut two = Player::get(server.port(), &address);
    two.read_at_least(5);
    open.send(()).unwrap();
    assert!(!one.finish().1);
    assert!(!two.finish().1);
    assert_eq!(origin.requests(), 2);

    assert_eq!(
        Player::get(server.port(), &address).whole(),
        (200, b"firstlater".to_vec())
    );
    assert_eq!(origin.requests(), 3);
}
