//! Playlists as origins really send them: redirected, with a blank start, and
//! with no length at all.

mod common;

use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};

use common::{addresses, caching, eventually, follow, respond, settle, Folder, Player, Upstream};

const MEDIA: &str = "#EXTM3U\n#EXTINF:2,\nseg0.ts\n#EXT-X-ENDLIST\n";

#[test]
fn resolves_a_redirected_playlist_against_where_it_was_found() {
    let origin = Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        match target {
            "/red/index.m3u8" => respond(stream, 302, "Location: /real/v/index.m3u8\r\n", b""),
            "/real/v/index.m3u8" => respond(stream, 200, "", MEDIA.as_bytes()),
            "/real/v/seg0.ts" => respond(stream, 200, "", b"the segment"),
            _ => respond(stream, 404, "", b""),
        }
    });
    let folder = Folder::new();
    let address = origin.url("/red/index.m3u8");
    let play = |port| {
        let listed = addresses(port, &address);
        follow(port, &listed[0]).whole()
    };
    let first = caching(folder.0.clone());
    assert_eq!(play(first.port()), (200, b"the segment".to_vec()));
    eventually("the files", || folder.names().len() == 2);
    drop(first);
    origin.stop();

    let server = caching(folder.0.clone());
    assert_eq!(play(server.port()), (200, b"the segment".to_vec()));
    // What the core noted for itself is not handed to the player.
    let (_, body) = Player::get(server.port(), &address).whole();
    assert!(!String::from_utf8(body).unwrap().contains("RNCV"));
}

#[test]
fn rewrites_a_playlist_with_blank_lines_or_marks_before_the_header() {
    for front in ["\n", "\r\n\r\n", "\u{feff}\n", "\n\u{feff}", " \n"] {
        let origin = Upstream::new(move |_, stream| {
            respond(stream, 200, "", format!("{front}{MEDIA}").as_bytes());
        });
        let folder = Folder::new();
        let server = caching(folder.0.clone());
        let (status, body) = Player::get(server.port(), &origin.url("/i.m3u8")).whole();
        let text = String::from_utf8(body).unwrap();
        assert_eq!(status, 200);
        assert!(text.starts_with("#EXTM3U\n"), "{front:?}: {text:?}");
        assert!(text.contains("__hls_origin_url"), "{front:?}: {text:?}");
    }
}

/// An answer that ends when the connection closes: no length, no chunks.
fn closing(stream: &mut std::net::TcpStream, body: &str) {
    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
    let _ = stream.write_all(body.as_bytes());
}

const MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n";

#[test]
fn keeps_a_closed_playlist_that_is_complete_and_plays_it_offline() {
    let origin = Upstream::new(|head, stream| {
        let body = if head.contains("master") {
            MASTER
        } else {
            MEDIA
        };
        closing(stream, body);
    });
    let folder = Folder::new();
    let (media, master) = (origin.url("/media.m3u8"), origin.url("/master.m3u8"));
    let first = caching(folder.0.clone());
    addresses(first.port(), &media);
    addresses(first.port(), &master);
    eventually("both playlists", || folder.names().len() == 2);
    drop(first);
    origin.stop();

    let server = caching(folder.0.clone());
    assert_eq!(addresses(server.port(), &media).len(), 1);
    assert_eq!(addresses(server.port(), &master).len(), 1);
}

#[test]
fn keeps_no_closed_playlist_that_may_be_cut_short() {
    let asked = AtomicUsize::new(0);
    let origin = Upstream::new(move |head, stream| {
        let path = head.split(' ').nth(1).unwrap();
        match path {
            // no end tag, or the end tag itself cut
            "/open.m3u8" => closing(stream, "#EXTM3U\n#EXTINF:2,\nseg0.ts\n"),
            "/tag.m3u8" => closing(stream, "#EXTM3U\n#EXTINF:2,\nseg0.ts\n#EXT-X-END"),
            // a master cut in a line, and one that is not the same twice
            "/half.m3u8" => closing(stream, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3"),
            _ if asked.fetch_add(1, Ordering::SeqCst) == 0 => closing(
                stream,
                &format!("{MASTER}#EXT-X-STREAM-INF:BANDWIDTH=2\nhigh.m3u8\n"),
            ),
            _ => closing(stream, MASTER),
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    for path in ["/open.m3u8", "/tag.m3u8", "/half.m3u8", "/cut.m3u8"] {
        let (status, _) = Player::get(server.port(), &origin.url(path)).whole();
        assert_eq!(status, 200, "{path}");
    }
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}
