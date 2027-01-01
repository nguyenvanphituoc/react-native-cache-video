//! Cases a review of the fixes found: redirects to a changing place, fMP4
//! segments nobody listed, and byte-range parts of a name that changes hands.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::{addresses, caching, eventually, follow, respond, Folder, Player, Upstream};
use rncv_core::index::{Index, PolicyKind};

/// Every request for `master` is sent on to another place.
fn rotating() -> Upstream {
    let edge = Arc::new(AtomicUsize::new(0));
    Upstream::new(move |head, stream| {
        let path = head.split(' ').nth(1).unwrap().to_string();
        if path == "/v/master.m3u8" {
            let next = format!(
                "Location: /edge{}/master.m3u8\r\n",
                edge.fetch_add(1, Ordering::SeqCst)
            );
            respond(stream, 302, &next, b"");
        } else if path.ends_with("master.m3u8") {
            respond(
                stream,
                200,
                "",
                b"#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/index.m3u8\n",
            );
        } else if path.ends_with(".m3u8") {
            respond(
                stream,
                200,
                "",
                b"#EXTM3U\n#EXTINF:1,\nseg0.ts\n#EXTINF:1,\nseg1.ts\n#EXT-X-ENDLIST\n",
            );
        } else {
            respond(stream, 200, "", b"segment");
        }
    })
}

#[test]
fn a_redirect_to_a_changing_place_keeps_one_name_for_each_segment() {
    let origin = rotating();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let url = origin.url("/v/master.m3u8");
    let segments = |port| {
        let variant = addresses(port, &url);
        let body = follow(port, &variant[0]).whole().1;
        common::served_addresses(&body)
    };
    for listed in segments(server.port()) {
        assert_eq!(follow(server.port(), &listed).whole().0, 200);
    }
    // two playlists and two segments
    eventually("the files", || folder.names().len() == 4);
    let first = folder.names();

    let listed = segments(server.port());
    assert_eq!(follow(server.port(), &listed[0]).whole().0, 200);
    assert_eq!(folder.names(), first);
    assert_eq!(origin.asked("/edge1/low/seg0.ts"), 0);

    origin.stop();
    for listed in segments(server.port()) {
        assert_eq!(follow(server.port(), &listed).whole().0, 200);
    }
}

#[test]
fn segments_of_a_listed_playlist_are_not_videos_of_their_own() {
    let folder = Folder::new();
    let playlist = "#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:1,\n1.mp4\n#EXT-X-ENDLIST\n";
    std::fs::write(folder.0.join("react-native-cache-video-AAA.m3u8"), playlist).unwrap();
    for number in 0..30 {
        folder.write(&format!("react-native-cache-video-B{number}.mp4"), 10);
    }
    let _index = Index::start(&folder.0, PolicyKind::Lfu, 5.0).unwrap();
    let left = folder
        .names()
        .iter()
        .filter(|n| n.ends_with(".mp4"))
        .count();
    assert_eq!(left, 30);
}

#[test]
fn the_parts_of_a_name_that_changes_hands_go_with_it() {
    let origin = Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap().to_string();
        let playlist = |line: &str| {
            format!("#EXTM3U\n#EXT-X-VERSION:4\n#EXTINF:1,\n#EXT-X-BYTERANGE:10@0\n{line}\n#EXT-X-ENDLIST\n")
        };
        match target.as_str() {
            "/a.m3u8" => respond(stream, 200, "", playlist("media.ts?v=1").as_bytes()),
            "/b.m3u8" => respond(stream, 200, "", playlist("media.ts").as_bytes()),
            _ => {
                let body: &[u8] = if target.contains("v=1") {
                    b"OLDOLDOLDO"
                } else {
                    b"NEWNEWNEWN"
                };
                respond(stream, 206, "Content-Range: bytes 0-9/10\r\n", body)
            }
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let get = |playlist: &str| {
        let listed = addresses(server.port(), &origin.url(playlist));
        let local = format!("http://127.0.0.1:{}", server.port());
        let target = listed[0].strip_prefix(&local).unwrap().to_string();
        let body = Player::ask(server.port(), "GET", &target, "Range: bytes=0-9\r\n")
            .whole()
            .1;
        eventually("the part", || {
            folder.names().iter().any(|name| name.contains("-0-9"))
        });
        body
    };
    assert_eq!(get("/a.m3u8"), b"OLDOLDOLDO");
    assert_eq!(get("/b.m3u8"), b"NEWNEWNEWN");
}
