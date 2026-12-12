//! A segment that is not cached reaches the player while it downloads.

mod common;

use std::io::Write;

use common::{caching, eventually, gate, respond, settle, wait_at, Folder, Player, Upstream};

#[test]
fn gives_the_player_bytes_before_the_origin_has_finished() {
    let (open, closed) = gate();
    let origin = Upstream::new(move |_, stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nfirst")
            .unwrap();
        wait_at(&closed);
        stream.write_all(b"later").unwrap();
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut player = Player::get(server.port(), &address);
    player.read_at_least(5);
    // The origin is still waiting, and nothing is kept yet.
    assert_eq!(player.body, b"first");
    assert_eq!(player.header("content-length"), Some("10"));
    assert_eq!(player.header("content-type"), Some("video/mp2t"));
    assert!(!folder.file(&address).exists());

    open.send(()).unwrap();
    assert_eq!(player.whole(), (200, b"firstlater".to_vec()));
}

#[test]
fn serves_an_empty_and_a_very_large_segment_whole() {
    const LARGE: usize = 24 * 1024 * 1024;
    let large: Vec<u8> = (0..LARGE).map(|i| (i % 251) as u8).collect();
    let body = large.clone();
    let origin = Upstream::new(move |head, stream| {
        let empty: &[u8] = b"";
        let large = head.starts_with("GET /large.ts ");
        respond(stream, 200, "", if large { &body } else { empty });
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, expected) in [("/empty.ts", Vec::new()), ("/large.ts", large)] {
        let address = origin.url(path);
        // from the origin, then from disk
        for _ in 0..2 {
            let mut player = Player::get(server.port(), &address);
            assert_eq!(player.status(), 200);
            let length = expected.len().to_string();
            assert_eq!(player.header("content-length"), Some(length.as_str()));
            let (received, complete) = player.finish();
            assert!(complete);
            assert!(received == expected, "{path}: wrong bytes");
            eventually("the file", || folder.file(&address).is_file());
        }
    }
    assert_eq!(origin.requests(), 2);
}

#[test]
fn keeps_a_segment_without_a_length_only_when_it_ends_cleanly() {
    let origin = Upstream::new(|head, stream| {
        let answer: &[u8] = match head.split(['/', '.']).nth(1) {
            Some("clean") => {
                b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nbytes\r\n0\r\n\r\n"
            }
            Some("cut") => b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nbytes\r\n",
            // ends when the connection does, whatever the reason
            _ => b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nbytes",
        };
        stream.write_all(answer).unwrap();
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, whole) in [("/clean.ts", true), ("/cut.ts", false), ("/open.ts", true)] {
        let mut player = Player::get(server.port(), &origin.url(path));
        assert_eq!(player.status(), 200);
        assert_eq!(player.header("content-length"), None);
        assert_eq!(player.finish(), (b"bytes".to_vec(), whole), "{path}");
    }
    let clean = folder.file(&origin.url("/clean.ts"));
    eventually("the clean one", || folder.names().len() == 1);
    assert_eq!(std::fs::read(clean).unwrap(), b"bytes");
}

#[test]
fn finishes_and_keeps_the_download_when_the_player_leaves() {
    let (open, closed) = gate();
    let origin = Upstream::new(move |_, stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nfirst")
            .unwrap();
        wait_at(&closed);
        stream.write_all(b"later").unwrap();
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");

    let mut player = Player::get(server.port(), &address);
    player.read_at_least(5);
    drop(player);
    settle();
    open.send(()).unwrap();

    let file = folder.file(&address);
    eventually("the file", || file.is_file());
    assert_eq!(std::fs::read(file).unwrap(), b"firstlater");
}

#[test]
fn shows_a_short_transfer_and_keeps_nothing_when_the_origin_drops() {
    let origin = Upstream::new(|_, stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nfirst")
            .unwrap();
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    let mut player = Player::get(server.port(), &origin.url("/seg.ts"));
    assert_eq!(player.status(), 200);
    assert_eq!(player.header("content-length"), Some("100"));
    let (received, complete) = player.finish();
    assert!(!complete);
    assert!(received.len() <= 5);
    eventually("no file left", || folder.names().is_empty());
}
