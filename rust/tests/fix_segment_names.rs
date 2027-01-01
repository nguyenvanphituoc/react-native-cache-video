//! Lines that only a query or an encoded `#` tells apart never share a file,
//! also across playlists, restarts and with the origin out of reach.

mod common;

use common::{addresses, caching, denylist, eventually, follow, respond, Folder, Player, Upstream};
use rncv_core::cache_name::file_name;

/// `/api/index.m3u8?video=X` lists `seg0.ts?video=X`; anything else is its own
/// path.
fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let (path, query) = target.split_once('?').unwrap_or((target, ""));
        let body = match path {
            "/api/index.m3u8" => format!("#EXTM3U\n#EXTINF:2,\nseg0.ts?{query}\n#EXT-X-ENDLIST\n"),
            "/api/plain.m3u8" => "#EXTM3U\n#EXTINF:2,\nseg0.ts\n#EXT-X-ENDLIST\n".to_string(),
            _ => target.to_string(),
        };
        respond(stream, 200, "", body.as_bytes());
    })
}

/// What the player gets for the only segment of `playlist`.
fn segment(port: u16, playlist: &str) -> String {
    let listed = addresses(port, playlist);
    let (status, body) = follow(port, &listed[0]).whole();
    assert_eq!(status, 200, "{playlist}");
    String::from_utf8(body).unwrap()
}

fn files(folder: &Folder, count: usize) {
    eventually("the files", || folder.names().len() == count);
}

#[test]
fn gives_each_playlist_its_own_segment_online_and_after_a_restart_offline() {
    let origin = origin();
    let folder = Folder::new();
    let a = origin.url("/api/index.m3u8?video=A");
    let b = origin.url("/api/index.m3u8?video=B");
    let first = caching(folder.0.clone());
    assert_eq!(segment(first.port(), &a), "/api/seg0.ts?video=A");
    files(&folder, 2);
    assert_eq!(segment(first.port(), &b), "/api/seg0.ts?video=B");
    files(&folder, 4);
    drop(first);
    origin.stop();

    let server = caching(folder.0.clone());
    assert_eq!(segment(server.port(), &b), "/api/seg0.ts?video=B");
    assert_eq!(segment(server.port(), &a), "/api/seg0.ts?video=A");
}

#[test]
fn does_not_give_a_query_line_the_file_of_a_plain_line() {
    let origin = origin();
    let folder = Folder::new();
    let first = caching(folder.0.clone());
    let plain = origin.url("/api/plain.m3u8");
    assert_eq!(segment(first.port(), &plain), "/api/seg0.ts");
    files(&folder, 2);
    drop(first);

    let server = caching(folder.0.clone());
    let b = origin.url("/api/index.m3u8?video=B");
    assert_eq!(segment(server.port(), &b), "/api/seg0.ts?video=B");
    assert_eq!(segment(server.port(), &plain), "/api/seg0.ts");
}

#[test]
fn a_video_listed_before_anything_was_downloaded_still_keeps_its_name() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let a = origin.url("/api/index.m3u8?video=A");
    let b = origin.url("/api/index.m3u8?video=B");
    let listed_a = addresses(server.port(), &a);
    let listed_b = addresses(server.port(), &b);
    let get = |address: &str| follow(server.port(), address).whole().1;
    assert_eq!(get(&listed_b[0]), b"/api/seg0.ts?video=B");
    assert_eq!(get(&listed_a[0]), b"/api/seg0.ts?video=A");
}

#[test]
fn a_new_signature_finds_the_same_file() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let first = origin.url("/api/index.m3u8?video=A&token=1");
    assert_eq!(
        segment(server.port(), &first),
        "/api/seg0.ts?video=A&token=1"
    );
    files(&folder, 2);
    let again = origin.url("/api/index.m3u8?video=A&token=2");
    assert_eq!(
        segment(server.port(), &again),
        "/api/seg0.ts?video=A&token=1"
    );
}

const HOST: &str = "https://cdn.example.com";

fn name(path: &str) -> String {
    file_name(&format!("{HOST}{path}"), &denylist()).unwrap()
}

#[test]
fn an_encoded_hash_is_part_of_the_name() {
    for (one, other) in [
        ("/a%231.ts", "/a%232.ts"),
        ("/a.ts?id=%231", "/a.ts?id=%232"),
        ("/a.ts?token=x%23y&v=1", "/a.ts?token=x%23y&v=2"),
        // the text `%23` is another file than the sign `#`
        ("/a%231.ts", "/a%25231.ts"),
    ] {
        assert_ne!(name(one), name(other), "{one} {other}");
    }
    assert!(name("/a%231.ts").ends_with(".ts"));
    // a signature with the sign is still no part of the name
    assert_eq!(name("/a.ts?v=1&token=x%23y"), name("/a.ts?v=1"));
    // a fragment written as one is no part of it either
    assert_eq!(name("/a.ts#t=%231"), name("/a.ts"));
}

#[test]
fn plays_two_segments_that_differ_after_an_encoded_hash() {
    let origin = Upstream::new(|head, stream| {
        let target = head.split(' ').nth(1).unwrap();
        let body = match target {
            "/h/index.m3u8" => "#EXTM3U\ns%231.ts\ns%232.ts\n",
            _ => target,
        };
        respond(stream, 200, "", body.as_bytes());
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let listed = addresses(server.port(), &origin.url("/h/index.m3u8"));
    for (address, expected) in listed.iter().zip(["/h/s%231.ts", "/h/s%232.ts"]) {
        let (_, body) = follow(server.port(), address).whole();
        assert_eq!(body, expected.as_bytes());
    }
    let _ = Player::get(server.port(), &origin.url("/h/s%231.ts")).whole();
}
