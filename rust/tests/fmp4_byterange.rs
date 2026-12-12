//! fMP4 (`EXT-X-MAP`) and `EXT-X-BYTERANGE` playlists, in the form
//! `scripts/origin/fixtures.sh` generates them.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::{
    addresses, caching, eventually, follow, respond, served_addresses, Folder, Player, Upstream,
};

const FMP4: &str = "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:2\n\
#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:2.000000,\nseg000.m4s\n#EXTINF:2.000000,\nseg001.m4s\n\
#EXT-X-ENDLIST\n";
const BYTERANGE: &str = "#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-TARGETDURATION:2\n\
#EXTINF:2.000000,\n#EXT-X-BYTERANGE:4@0\nmedia.ts\n#EXTINF:2.000000,\n#EXT-X-BYTERANGE:4@4\n\
media.ts\n#EXTINF:2.000000,\n#EXT-X-BYTERANGE:4@8\nmedia.ts\n#EXT-X-ENDLIST\n";
const MEDIA: &[u8] = b"aaaabbbbcccc";

/// Both fixtures; any other file is its own path.
fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let range = head
            .lines()
            .find_map(|line| line.strip_prefix("range: bytes="))
            .and_then(|r| r.trim().split_once('-'))
            .map(|(a, b)| (a.parse::<usize>().unwrap(), b.parse::<usize>().unwrap()));
        match (target, range) {
            ("/fmp4/index.m3u8", _) => respond(stream, 200, "", FMP4.as_bytes()),
            ("/byterange/index.m3u8", _) => respond(stream, 200, "", BYTERANGE.as_bytes()),
            (_, Some((from, to))) => {
                let extra = format!("Content-Range: bytes {from}-{to}/{}\r\n", MEDIA.len());
                respond(stream, 206, &extra, &MEDIA[from..=to]);
            }
            _ => respond(stream, 200, "", target.as_bytes()),
        }
    })
}

/// A served address asked for as a player does, with a range or without.
fn ask(port: u16, address: &str, range: &str) -> Player {
    if range.is_empty() {
        return follow(port, address);
    }
    let target = address
        .strip_prefix(&format!("http://127.0.0.1:{port}"))
        .unwrap();
    Player::ask(port, "GET", target, &format!("Range: bytes={range}\r\n"))
}

/// Status, type and body.
fn answer(mut player: Player) -> (u16, String, Vec<u8>) {
    let status = player.status();
    let kind = player.header("content-type").unwrap_or("").to_string();
    let (body, complete) = player.finish();
    assert!(complete, "short transfer");
    (status, kind, body)
}

#[test]
fn serves_both_fixtures_rewritten_and_with_types_a_player_accepts() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let mut playlist = Player::get(port, &origin.url("/fmp4/index.m3u8"));
    assert_eq!(playlist.status(), 200);
    assert_eq!(
        playlist.header("content-type"),
        Some("application/vnd.apple.mpegurl")
    );
    let (body, _) = playlist.finish();
    let files = served_addresses(&body);
    assert_eq!(files.len(), 3);
    assert!(files
        .iter()
        .all(|a| a.starts_with(&format!("http://127.0.0.1:{port}/fmp4/"))));
    for address in &files {
        assert_eq!(answer(follow(port, address)).1, "video/mp4", "{address}");
    }

    let ranges = addresses(port, &origin.url("/byterange/index.m3u8"));
    assert_eq!(ranges.len(), 3);
    let (status, kind, body) = answer(ask(port, &ranges[1], "4-7"));
    assert_eq!(
        (status, kind.as_str(), &body[..]),
        (206, "video/mp2t", &b"bbbb"[..])
    );
}

#[test]
fn types_a_file_without_an_extension_by_the_playlist_that_lists_it() {
    let origin = Upstream::new(|head, stream| {
        let body: &[u8] = match head.split(' ').nth(1).unwrap() {
            "/fmp4.m3u8" => b"#EXTM3U\n#EXT-X-MAP:URI=\"init\"\n#EXTINF:2.0,\npart\n",
            "/ts.m3u8" => b"#EXTM3U\n#EXTINF:2.0,\nother\n",
            _ => b"bytes",
        };
        respond(stream, 200, "", body);
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    for (playlist, expected) in [("/fmp4.m3u8", "video/mp4"), ("/ts.m3u8", "video/mp2t")] {
        for address in addresses(port, &origin.url(playlist)) {
            assert_eq!(answer(follow(port, &address)).1, expected, "{address}");
        }
    }
}

#[test]
fn keeps_each_range_of_one_address_under_its_own_name() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();
    let segments = addresses(port, &origin.url("/byterange/index.m3u8"));
    assert_eq!(segments[0], segments[2]);

    for _ in 0..2 {
        for (range, expected) in [("0-3", "aaaa"), ("4-7", "bbbb"), ("8-11", "cccc")] {
            let (status, _, body) = answer(ask(port, &segments[0], range));
            assert_eq!((status, body), (206, expected.as_bytes().to_vec()));
        }
        eventually("the playlist and three parts", || folder.names().len() == 4);
    }
    // the playlist and one request per range
    assert_eq!(origin.requests(), 4);
    let whole = folder.file(&origin.url("/byterange/media.ts"));
    assert!(!whole.exists());
}

#[test]
fn rewrites_the_address_of_a_map_and_keeps_its_byterange_attribute() {
    let origin = Upstream::serving(
        200,
        b"#EXTM3U\n#EXT-X-MAP:URI=\"main.mp4\",BYTERANGE=\"720@0\"\n#EXTINF:2.0,\nmain.mp4\n",
    );
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let (status, body) = Player::get(port, &origin.url("/index.m3u8")).whole();
    assert_eq!(status, 200);
    let text = String::from_utf8(body).unwrap();
    let map = text.lines().nth(1).unwrap();
    assert!(
        map.starts_with(&format!(
            "#EXT-X-MAP:URI=\"http://127.0.0.1:{port}/main.mp4?"
        )),
        "{map}"
    );
    assert!(map.ends_with("\",BYTERANGE=\"720@0\""), "{map}");
}

#[test]
fn plays_cached_fixtures_with_the_origin_stopped() {
    let origin = origin();
    let folder = Folder::new();
    let first = caching(folder.0.clone());
    let fmp4 = origin.url("/fmp4/index.m3u8");
    let byterange = origin.url("/byterange/index.m3u8");
    for address in addresses(first.port(), &fmp4) {
        assert_eq!(follow(first.port(), &address).whole().0, 200);
    }
    let segment = addresses(first.port(), &byterange).remove(0);
    assert_eq!(answer(ask(first.port(), &segment, "4-7")).0, 206);
    eventually("the files", || folder.names().len() == 6);
    drop(first);
    origin.stop();

    let server = caching(folder.0.clone());
    let port = server.port();
    let files = addresses(port, &fmp4);
    for (address, expected) in files.iter().zip(["init.mp4", "seg000.m4s", "seg001.m4s"]) {
        assert_eq!(
            follow(port, address).whole(),
            (200, format!("/fmp4/{expected}").into_bytes())
        );
    }
    let segment = addresses(port, &byterange).remove(0);
    let (status, _, body) = answer(ask(port, &segment, "4-7"));
    assert_eq!((status, &body[..]), (206, &b"bbbb"[..]));
}

#[test]
fn passes_the_404_of_an_initialisation_file_to_the_player() {
    let missing = Arc::new(AtomicBool::new(true));
    let origin = {
        let missing = Arc::clone(&missing);
        Upstream::new(move |head, stream| match head.split(' ').nth(1).unwrap() {
            "/index.m3u8" => respond(stream, 200, "", FMP4.as_bytes()),
            _ if missing.load(Ordering::SeqCst) => respond(stream, 404, "", b"gone"),
            _ => respond(stream, 200, "", b"init"),
        })
    };
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();
    let init = addresses(port, &origin.url("/index.m3u8")).remove(0);

    assert_eq!(follow(port, &init).whole().0, 404);
    assert_eq!(answer(ask(port, &init, "0-3")).0, 404);
    assert_eq!(folder.names().len(), 1);

    missing.store(false, Ordering::SeqCst);
    assert_eq!(follow(port, &init).whole(), (200, b"init".to_vec()));
}
