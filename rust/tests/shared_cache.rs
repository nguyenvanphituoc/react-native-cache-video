//! One cache folder for both proxies: what the JavaScript proxy wrote serves
//! without a new download, and what the core writes carries JavaScript's name.
//!
//! `Folder::file(address)` is the file of `address`; that both derive the same
//! name for it is what `tests/cache_name.rs` shows. For a relative line with a
//! query, JavaScript's address is the one without the query.

mod common;

use common::{
    addresses, caching, eventually, follow, proxied, respond, settle, Folder, Player, Upstream,
};

const MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv/index.m3u8?session=9\n";
const MEDIA: &str = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4?v=3\"\n#EXTINF:2.0,\nseg0.ts?v=1\n\
#EXTINF:2.0,\nseg1.ts?token=signed\n#EXTINF:2.0,\n/root/seg2.ts?v=1\n#EXT-X-ENDLIST\n";

/// An origin with the two playlists above; anything else is its own path.
fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let body = match target.split('?').next().unwrap() {
            "/master.m3u8" => MASTER,
            "/v/index.m3u8" => MEDIA,
            _ => target,
        };
        respond(stream, 200, "", body.as_bytes());
    })
}

/// What the JavaScript proxy leaves in the folder after playing the video.
fn cached_by_javascript(origin: &Upstream, folder: &Folder) {
    for (address, body) in [
        ("/master.m3u8", MASTER),
        ("/v/index.m3u8", MEDIA),
        ("/v/init.mp4", "init"),
        ("/v/seg0.ts", "zero"),
        ("/v/seg1.ts", "one"),
        ("/root/seg2.ts?v=1", "two"),
    ] {
        std::fs::write(folder.file(&origin.url(address)), body).unwrap();
    }
}

#[test]
fn serves_what_javascript_wrote_without_asking_the_origin_for_it() {
    let origin = origin();
    let folder = Folder::new();
    cached_by_javascript(&origin, &folder);
    let before = folder.names();
    let server = caching(folder.0.clone());
    let port = server.port();

    let media = addresses(port, &origin.url("/master.m3u8"));
    let (status, body) = follow(port, &media[0]).whole();
    assert_eq!(status, 200);
    let files = common::served_addresses(&body);
    assert_eq!(files.len(), 4);
    for (address, expected) in files.iter().zip(["init", "zero", "one", "two"]) {
        assert_eq!(
            follow(port, address).whole(),
            (200, expected.as_bytes().to_vec()),
            "{address}"
        );
    }

    settle();
    // The two playlists are fetched anew, as the JavaScript proxy does; the
    // variant is asked for with its query.
    assert_eq!(origin.requests(), 2);
    assert!(origin.head(1).starts_with("GET /v/index.m3u8?session=9 "));
    assert_eq!(folder.names(), before);
}

#[test]
fn writes_a_relative_line_with_a_query_under_javascripts_name() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let media = addresses(port, &origin.url("/master.m3u8"));
    let files = addresses_of(port, &media[0]);
    for address in &files {
        assert_eq!(follow(port, address).whole().0, 200);
    }

    // The origin still gets the query.
    assert!(origin.head(2).starts_with("GET /v/init.mp4?v=3 "));
    assert!(origin.head(3).starts_with("GET /v/seg0.ts?v=1 "));
    let mut expected: Vec<String> = [
        "/master.m3u8",
        "/v/index.m3u8",
        "/v/init.mp4",
        "/v/seg0.ts",
        "/v/seg1.ts",
        "/root/seg2.ts?v=1",
    ]
    .iter()
    .map(|address| {
        let file = folder.file(&origin.url(address));
        file.file_name().unwrap().to_str().unwrap().to_string()
    })
    .collect();
    expected.sort();
    eventually("the files", || folder.names() == expected);
}

fn addresses_of(port: u16, address: &str) -> Vec<String> {
    let (status, body) = follow(port, address).whole();
    assert_eq!(status, 200);
    common::served_addresses(&body)
}

#[test]
fn gives_lines_that_only_a_query_tells_apart_their_own_files() {
    let origin = Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let body = match target {
            "/index.m3u8" => "#EXTM3U\ncut.ts?n=1\ncut.ts?n=2\nboth.ts\nboth.ts?n=1\n",
            _ => target,
        };
        respond(stream, 200, "", body.as_bytes());
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let files = addresses(port, &origin.url("/index.m3u8"));
    for _ in 0..2 {
        for (address, expected) in
            files
                .iter()
                .zip(["/cut.ts?n=1", "/cut.ts?n=2", "/both.ts", "/both.ts?n=1"])
        {
            assert_eq!(
                follow(port, address).whole(),
                (200, expected.as_bytes().to_vec())
            );
        }
        eventually("the files", || folder.names().len() == 5);
    }
    assert_eq!(origin.requests(), 5);
}

#[test]
fn finds_a_ranged_file_with_and_without_an_extension() {
    let origin = Upstream::serving(206, b"from the origin");
    let folder = Folder::new();
    let server = caching(folder.0.clone());

    for (path, suffix) in [("/seg.ts", "-10-19.ts"), ("/segment", "-10-19")] {
        let address = origin.url(path);
        // `<name>-<from>-<to>` before the extension, as `absoluteFilePath`
        let whole = folder.file(&address);
        let name = whole.file_name().unwrap().to_str().unwrap();
        let stem = name.strip_suffix(".ts").unwrap_or(name);
        std::fs::write(folder.0.join(format!("{stem}{suffix}")), b"0123456789").unwrap();

        for method in ["GET", "HEAD"] {
            let range = "Range: bytes=10-19\r\n";
            let mut player = Player::ask(server.port(), method, &proxied(&address), range);
            assert_eq!(player.status(), 200, "{path}");
            assert_eq!(player.header("content-length"), Some("10"));
            if method == "GET" {
                assert_eq!(player.finish(), (b"0123456789".to_vec(), true));
            }
        }
    }
    assert_eq!(origin.requests(), 0);

    // Any other range is not that file.
    for range in ["bytes=10-", "bytes=10-19,30-39", "bytes=11-19"] {
        let target = proxied(&origin.url("/seg.ts"));
        let header = format!("Range: {range}\r\n");
        let mut player = Player::ask(server.port(), "GET", &target, &header);
        assert_eq!(player.status(), 206, "{range}");
        assert_eq!(player.finish(), (b"from the origin".to_vec(), true));
    }
    assert_eq!(origin.requests(), 3);
}

#[test]
fn never_serves_a_javascript_part_file() {
    let origin = Upstream::serving(404, b"");
    let folder = Folder::new();
    let address = origin.url("/seg.ts");
    let playlist = origin.url("/index.m3u8");
    let mut parts = Vec::new();
    for file in [folder.file(&address), folder.file(&playlist)] {
        let mut part = file.into_os_string();
        part.push(".part");
        std::fs::write(&part, b"#EXTM3U\nhalf").unwrap();
        parts.push(part);
    }
    let server = caching(folder.0.clone());

    for wanted in [&address, &playlist] {
        assert_eq!(Player::get(server.port(), wanted).whole().0, 404);
    }
    let ranged = Player::ask(
        server.port(),
        "GET",
        &proxied(&address),
        "Range: bytes=0-3\r\n",
    );
    assert_eq!(ranged.whole().0, 404);
    assert_eq!(origin.requests(), 3);
    for part in parts {
        assert_eq!(std::fs::read(part).unwrap(), b"#EXTM3U\nhalf");
    }
}

#[test]
fn downloads_again_a_file_that_was_deleted() {
    let origin = Upstream::serving(200, b"the segment");
    let folder = Folder::new();
    let address = origin.url("/seg.ts");
    let file = folder.file(&address);
    std::fs::write(&file, b"the segment").unwrap();
    let server = caching(folder.0.clone());
    let expected = (200, b"the segment".to_vec());

    assert_eq!(Player::get(server.port(), &address).whole(), expected);
    assert_eq!(origin.requests(), 0);
    std::fs::remove_file(&file).unwrap();
    assert_eq!(Player::get(server.port(), &address).whole(), expected);
    assert_eq!(origin.requests(), 1);
    eventually("the file", || file.is_file());
}
