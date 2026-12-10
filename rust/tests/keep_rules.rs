//! Only a complete file of a successful answer is kept, in the cache folder,
//! and an origin error reaches the player with its status.

mod common;

use std::io::Write;

use common::{caching, eventually, respond, settle, Folder, Player, Upstream};

#[test]
fn keeps_a_complete_answer_under_its_cache_name() {
    let origin = Upstream::serving(200, b"the segment");
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/hls/seg.ts?token=signed&q=1");

    let expected = (200, b"the segment".to_vec());
    assert_eq!(Player::get(server.port(), &address).whole(), expected);
    let file = folder.file(&address);
    eventually("the file", || file.is_file());
    assert_eq!(std::fs::read(&file).unwrap(), b"the segment");
    assert_eq!(folder.names().len(), 1);
    assert!(folder.names()[0].starts_with("react-native-cache-video-"));
    assert!(folder.names()[0].ends_with(".ts"));

    // From disk now, under another signature too.
    let again = origin.url("/hls/seg.ts?token=other&q=1");
    assert_eq!(Player::get(server.port(), &again).whole(), expected);
    assert_eq!(origin.requests(), 1);
}

#[test]
fn keeps_no_short_body_and_nothing_past_the_announced_length() {
    let origin = Upstream::new(|head, stream| {
        let sent = if head.starts_with("GET /short") {
            "123456789"
        } else {
            "12345678901"
        };
        let answer = format!("HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{sent}");
        stream.write_all(answer.as_bytes()).unwrap();
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for path in ["/short.ts", "/short.m3u8"] {
        let mut player = Player::get(server.port(), &origin.url(path));
        let _ = player.status();
        let _ = player.finish();
    }
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());

    // A byte past the announced length is not part of the answer: the client
    // never reads it, so it reaches neither the player nor the file.
    let address = origin.url("/over.ts");
    assert_eq!(
        Player::get(server.port(), &address).whole(),
        (200, b"1234567890".to_vec())
    );
    let file = folder.file(&address);
    eventually("the file", || file.is_file());
    assert_eq!(std::fs::read(file).unwrap(), b"1234567890");
}

#[test]
fn passes_the_origins_error_status_on_and_keeps_nothing() {
    let origin = Upstream::new(|head, stream| {
        let status = if head.contains("missing") { 404 } else { 500 };
        respond(stream, status, "", b"an error page");
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, status) in [
        ("/missing.ts", 404),
        ("/broken.ts", 500),
        ("/missing.m3u8", 404),
        ("/broken.m3u8", 500),
    ] {
        let (received, body) = Player::get(server.port(), &origin.url(path)).whole();
        assert_eq!(received, status, "{path}");
        assert!(!body.starts_with(b"an error"), "{path}");
    }
    settle();
    assert!(folder.names().is_empty());
}

#[test]
fn keeps_no_part_of_a_file() {
    let origin = Upstream::new(|head, stream| {
        if head.contains("encoded") {
            respond(stream, 200, "Content-Encoding: gzip\r\n", b"packed");
        } else {
            respond(stream, 206, "Content-Range: bytes 0-3/10\r\n", b"part");
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    // a part that is not the range the player asked for, one for an open
    // range, and one the player asked no range for
    for (path, headers) in [
        ("/a.ts", "Range: bytes=1-4\r\n"),
        ("/b.ts", "Range: bytes=0-\r\n"),
        ("/c.ts", ""),
    ] {
        let target = common::proxied(&origin.url(path));
        let mut player = Player::ask(server.port(), "GET", &target, headers);
        assert_eq!(player.status(), 206, "{path}");
        assert_eq!(player.finish(), (b"part".to_vec(), true), "{path}");
    }
    assert!(origin.head(0).contains("range: bytes=1-4\r\n"));

    let mut player = Player::get(server.port(), &origin.url("/encoded.ts"));
    assert_eq!(player.status(), 200);
    assert_eq!(player.header("content-encoding"), Some("gzip"));
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}

#[test]
fn removes_its_leftovers_at_start_and_leaves_javascripts() {
    let folder = Folder::new();
    for name in [
        "react-native-cache-video-1A.ts.0.core.part",
        "react-native-cache-video-2B.m3u8.7.core.part",
        "react-native-cache-video-3C.ts.part",
        "react-native-cache-video-4D.ts",
        "react-native-cache-video",
    ] {
        std::fs::write(folder.0.join(name), b"x").unwrap();
    }
    let _server = caching(folder.0.clone());
    assert_eq!(
        folder.names(),
        [
            "react-native-cache-video",
            "react-native-cache-video-3C.ts.part",
            "react-native-cache-video-4D.ts",
        ]
    );
}

#[test]
fn still_gives_the_player_its_bytes_when_the_folder_cannot_be_written() {
    let origin = Upstream::serving(200, b"the segment");
    let folder = Folder::new();
    let blocked = folder.0.join("not-a-folder");
    std::fs::write(&blocked, b"").unwrap();
    let server = caching(blocked);

    for _ in 0..2 {
        assert_eq!(
            Player::get(server.port(), &origin.url("/seg.ts")).whole(),
            (200, b"the segment".to_vec())
        );
    }
    assert_eq!(origin.requests(), 2);
}
