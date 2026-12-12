//! Playlists: every address points at the core, the file on disk keeps the
//! origin's text, and nothing but an address changes.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::{caching, respond, Folder, Player, Upstream};

const TYPE: &str = "application/vnd.apple.mpegurl";

/// The proxy address of `http://127.0.0.1:{origin}{path}{query}`, in the form
/// `reverseProxyURL` writes it.
fn through(port: u16, origin: u16, path: &str, query: &str) -> String {
    let query = query.replace('?', "%3F").replace('=', "%3D");
    format!(
        "http://127.0.0.1:{port}{path}?__hls_origin_url=http%3A%2F%2F127.0.0.1%3A{origin}{}{query}",
        path.replace('/', "%2F")
    )
}

fn fetch(port: u16, address: &str) -> (u16, Option<String>, Vec<u8>) {
    let mut player = Player::get(port, address);
    let status = player.status();
    let kind = player.header("content-type").map(String::from);
    let (body, complete) = player.finish();
    assert!(complete);
    (status, kind, body)
}

#[test]
fn points_every_address_of_a_master_and_a_media_playlist_at_the_core() {
    const MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nts/index.m3u8\n";
    const MEDIA: &str =
        "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg000.ts\n#EXT-X-ENDLIST\n";
    let origin = Upstream::new(|head, stream| {
        let body = if head.starts_with("GET /master.m3u8 ") {
            MASTER
        } else {
            MEDIA
        };
        respond(stream, 200, "Content-Type: text/plain\r\n", body.as_bytes());
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let (status, kind, body) = fetch(port, &origin.url("/master.m3u8"));
    assert_eq!((status, kind.as_deref()), (200, Some(TYPE)));
    let media = through(port, origin.port, "/ts/index.m3u8", "");
    assert_eq!(
        String::from_utf8(body).unwrap(),
        MASTER.replace("ts/index.m3u8", &media)
    );

    // What the player does next: ask for the address it was given.
    let target = media
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap();
    let (status, body) = Player::ask(port, "GET", target, "").whole();
    assert_eq!(status, 200);
    let segment = through(port, origin.port, "/ts/seg000.ts", "");
    assert_eq!(
        String::from_utf8(body).unwrap(),
        MEDIA.replace("seg000.ts", &segment)
    );

    for (path, text) in [("/master.m3u8", MASTER), ("/ts/index.m3u8", MEDIA)] {
        let file = folder.file(&origin.url(path));
        assert_eq!(std::fs::read_to_string(file).unwrap(), text);
    }
}

#[test]
fn changes_only_the_address_attribute_of_a_line() {
    let origin = Upstream::new(|_, stream| {
        let text = [
            "#EXTM3U",
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"audio/en.m3u8\",NAME=\"English, URI=no\",DEFAULT=YES",
            "#EXT-X-MAP:URI=\"/init.mp4\",BYTERANGE=\"720@0\"",
            "#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://key\"",
            "#EXT-X-SESSION-DATA:DATA-ID=\"x\",VALUE=\"URI=\"",
            "#EXTINF:2.0,a title, with = signs",
            "relative.ts?v=1",
            "/root/relative.ts",
            "http://127.0.0.1:1/absolute.ts",
            "../up.ts",
            "",
        ]
        .join("\r\n");
        respond(stream, 200, "", text.as_bytes());
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();
    let at = |path, query| through(port, origin.port, path, query);

    let (_, _, body) = fetch(port, &origin.url("/hls/v1/index.m3u8"));
    let expected = [
        "#EXTM3U".to_string(),
        format!(
            "#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",URI=\"{}\",NAME=\"English, URI=no\",DEFAULT=YES",
            at("/hls/v1/audio/en.m3u8", "")
        ),
        format!("#EXT-X-MAP:URI=\"{}\",BYTERANGE=\"720@0\"", at("/init.mp4", "")),
        "#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://key\"".to_string(),
        "#EXT-X-SESSION-DATA:DATA-ID=\"x\",VALUE=\"URI=\"".to_string(),
        "#EXTINF:2.0,a title, with = signs".to_string(),
        at("/hls/v1/relative.ts", "?v=1"),
        at("/root/relative.ts", ""),
        "http://127.0.0.1:{port}/absolute.ts?__hls_origin_url=http%3A%2F%2F127.0.0.1%3A1%2Fabsolute.ts"
            .replace("{port}", &port.to_string()),
        // the path is resolved; the origin address keeps the reference
        format!(
            "http://127.0.0.1:{port}/hls/up.ts?__hls_origin_url=http%3A%2F%2F127.0.0.1%3A{}%2Fhls%2Fv1%2F..%2Fup.ts",
            origin.port
        ),
        String::new(),
    ]
    .join("\r\n");
    assert_eq!(String::from_utf8(body).unwrap(), expected);
}

#[test]
fn passes_a_body_that_is_no_playlist_unchanged_and_does_not_keep_it() {
    const PAGE: &[u8] = b"<html>\nsign in\n</html>";
    const NOT_TEXT: &[u8] = b"#EXTM3U\n\xff\xfe\x00\nseg.ts\n";
    const BROKEN: &[u8] = b"#EXTM3U\n#EXT-X-MAP:URI=\"unclosed\n#:=\n#EXT-X-KEY:URI=\"\"\n=,\n";
    let origin = Upstream::new(|head, stream| {
        let body = match head.split(['/', '.']).nth(1) {
            Some("page") => PAGE,
            Some("binary") => NOT_TEXT,
            _ => BROKEN,
        };
        respond(stream, 200, "Content-Type: text/html\r\n", body);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, body) in [("/page.m3u8", PAGE), ("/binary.m3u8", NOT_TEXT)] {
        let (status, kind, received) = fetch(server.port(), &origin.url(path));
        assert_eq!((status, kind.as_deref()), (200, Some("text/html")));
        assert_eq!(received, body);
    }
    assert!(folder.names().is_empty());

    // Broken tags are left alone rather than trusted.
    let (status, _, received) = fetch(server.port(), &origin.url("/broken.m3u8"));
    assert_eq!(status, 200);
    let received = String::from_utf8(received).unwrap();
    assert!(received.starts_with("#EXTM3U\n#EXT-X-MAP:URI=\"unclosed\n#:=\n#EXT-X-KEY:URI=\"\"\n"));
}

#[test]
fn rewrites_the_stored_origin_text_with_the_port_of_the_next_server() {
    let down = Arc::new(AtomicBool::new(false));
    let origin = {
        let down = Arc::clone(&down);
        Upstream::new(move |_, stream| match down.load(Ordering::Relaxed) {
            true => respond(stream, 503, "", b"gone"),
            false => respond(stream, 200, "", b"#EXTM3U\nseg.ts\n"),
        })
    };
    let folder = Folder::new();
    let address = origin.url("/index.m3u8");
    let line = |port| format!("#EXTM3U\n{}\n", through(port, origin.port, "/seg.ts", ""));

    let first = caching(folder.0.clone());
    assert_eq!(
        Player::get(first.port(), &address).whole(),
        (200, line(first.port()).into_bytes())
    );

    down.store(true, Ordering::Relaxed);
    // Started while the first still holds its port, so the ports differ.
    let second = caching(folder.0.clone());
    assert_ne!(first.port(), second.port());
    drop(first);
    assert_eq!(
        Player::get(second.port(), &address).whole(),
        (200, line(second.port()).into_bytes())
    );
}

#[test]
fn serves_a_playlist_that_cannot_be_written() {
    let origin = Upstream::serving(200, b"#EXTM3U\nseg.ts\n");
    let folder = Folder::new();
    // A file where the cache folder should be: nothing can be written.
    let blocked = folder.0.join("not-a-folder");
    std::fs::write(&blocked, b"").unwrap();
    let server = caching(blocked);

    let (status, kind, body) = fetch(server.port(), &origin.url("/index.m3u8"));
    assert_eq!((status, kind.as_deref()), (200, Some(TYPE)));
    assert!(String::from_utf8(body)
        .unwrap()
        .contains("__hls_origin_url"));
    assert_eq!(folder.names(), ["not-a-folder"]);
}

#[test]
fn parses_a_playlist_that_starts_with_a_byte_order_mark() {
    const BOM: &str = "\u{feff}";
    const MEDIA: &str =
        "#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.0,\nseg000.ts\n#EXT-X-ENDLIST\n";
    let origin = Upstream::new(|head, stream| {
        let body = match head.split(['/', '.']).nth(1) {
            Some("bom") => format!("{BOM}{MEDIA}"),
            Some("only") => format!("{BOM}#EXTM3U\n"),
            Some("middle") => format!("#EXTM3U\n{BOM}seg000.ts\n"),
            Some("seg000") => "segment".to_string(),
            // EF BB, then a letter: not UTF-8, so not a playlist.
            _ => return respond(stream, 200, "", b"\xef\xbbA#EXTM3U\nseg000.ts\n"),
        };
        respond(stream, 200, "", body.as_bytes());
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    // The segments are listed and rewritten; the mark is not passed on.
    let (status, kind, body) = fetch(port, &origin.url("/bom.m3u8"));
    assert_eq!((status, kind.as_deref()), (200, Some(TYPE)));
    let segment = through(port, origin.port, "/seg000.ts", "");
    assert_eq!(
        String::from_utf8(body).unwrap(),
        MEDIA.replace("seg000.ts", &segment)
    );
    // The listed segment is fetched.
    let target = segment
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap();
    let (status, body) = Player::ask(port, "GET", target, "").whole();
    assert_eq!((status, body.as_slice()), (200, &b"segment"[..]));
    // The file keeps the origin's text, mark included.
    let stored = std::fs::read(folder.file(&origin.url("/bom.m3u8"))).unwrap();
    assert_eq!(stored, format!("{BOM}{MEDIA}").as_bytes());

    // Only the mark and the header: nothing is listed, nothing crashes.
    let (status, kind, body) = fetch(port, &origin.url("/only.m3u8"));
    assert_eq!((status, kind.as_deref()), (200, Some(TYPE)));
    assert_eq!(String::from_utf8(body).unwrap(), "#EXTM3U\n");

    // A mark inside the file is no mark: that line is not the segment.
    let (status, _, body) = fetch(port, &origin.url("/middle.m3u8"));
    assert_eq!(status, 200);
    assert!(!String::from_utf8(body).unwrap().contains(&segment));

    // EF BB and a letter: no playlist, passed on as it is.
    let (status, kind, body) = fetch(port, &origin.url("/broken.m3u8"));
    assert_eq!(status, 200);
    assert_ne!(kind.as_deref(), Some(TYPE));
    assert_eq!(body, b"\xef\xbbA#EXTM3U\nseg000.ts\n");
}
