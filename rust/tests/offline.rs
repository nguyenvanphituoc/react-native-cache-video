//! With the origin out of reach, a video plays as far as its files are cached,
//! and everything else ends in an error status.

mod common;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use common::{
    addresses, caching, eventually, follow, respond, served_addresses, Folder, Player, Upstream,
};

const MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv/index.m3u8?session=9\n";
const MEDIA: &str =
    "#EXTM3U\n#EXTINF:2.0,\nseg0.ts?v=1\n#EXTINF:2.0,\nseg1.ts\n#EXTINF:2.0,\nseg2.ts\n";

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

/// The addresses of the segments, reached as a player reaches them.
fn open(port: u16, master: &str) -> Vec<String> {
    let variant = addresses(port, master);
    let (status, body) = follow(port, &variant[0]).whole();
    assert_eq!(status, 200);
    served_addresses(&body)
}

/// Plays the first `count` segments and waits until they are on disk.
fn play(port: u16, master: &str, folder: &Folder, count: usize) {
    for address in &open(port, master)[..count] {
        assert_eq!(follow(port, address).whole().0, 200);
    }
    eventually("the files", || folder.names().len() == 2 + count);
}

#[test]
fn plays_a_played_video_with_the_origin_stopped() {
    let origin = origin();
    let folder = Folder::new();
    let master = origin.url("/master.m3u8");
    let first = caching(folder.0.clone());
    play(first.port(), &master, &folder, 3);
    drop(first);
    origin.stop();

    // A new server, as after the app was closed.
    let server = caching(folder.0.clone());
    let port = server.port();
    let segments = open(port, &master);
    assert_eq!(segments.len(), 3);
    for (address, expected) in segments
        .iter()
        .zip(["/v/seg0.ts?v=1", "/v/seg1.ts", "/v/seg2.ts"])
    {
        assert_eq!(
            follow(port, address).whole(),
            (200, expected.as_bytes().to_vec())
        );
    }
}

#[test]
fn serves_the_cached_segments_and_answers_the_next_with_an_error() {
    let origin = origin();
    let folder = Folder::new();
    let master = origin.url("/master.m3u8");
    let server = caching(folder.0.clone());
    let port = server.port();
    play(port, &master, &folder, 2);
    origin.stop();

    let segments = open(port, &master);
    for address in &segments[..2] {
        assert_eq!(follow(port, address).whole().0, 200);
    }
    assert_eq!(follow(port, &segments[2]).whole().0, 502);
    assert_eq!(folder.names().len(), 4);
}

#[test]
fn answers_502_when_nothing_is_stored() {
    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    origin.stop();

    for path in ["/master.m3u8", "/v/seg1.ts"] {
        let answer = Player::get(server.port(), &origin.url(path));
        assert_eq!(answer.whole().0, 502, "{path}");
    }
    assert!(folder.names().is_empty());
}

#[test]
fn serves_the_stored_copy_when_the_origin_answers_500_and_leaves_the_file() {
    let broken = Arc::new(AtomicBool::new(false));
    let origin = {
        let broken = Arc::clone(&broken);
        Upstream::new(move |_, stream| match broken.load(Ordering::SeqCst) {
            true => respond(stream, 500, "", b"#EXTM3U\nan-error-page.ts\n"),
            false => respond(stream, 200, "", b"#EXTM3U\nseg.ts\n"),
        })
    };
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/index.m3u8");
    let fresh = Player::get(server.port(), &address).whole();
    let file = folder.file(&address);
    let written = std::fs::metadata(&file).unwrap().modified().unwrap();

    broken.store(true, Ordering::SeqCst);
    assert_eq!(Player::get(server.port(), &address).whole(), fresh);
    assert_eq!(std::fs::read(&file).unwrap(), b"#EXTM3U\nseg.ts\n");
    assert_eq!(
        std::fs::metadata(&file).unwrap().modified().unwrap(),
        written
    );
    assert_eq!(folder.names().len(), 1);
}

#[cfg(unix)]
#[test]
fn answers_with_an_error_when_the_stored_copy_cannot_be_read() {
    use std::os::unix::fs::PermissionsExt;

    let origin = origin();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let closed = origin.url("/closed.m3u8");
    let folded = origin.url("/folded.m3u8");
    let binary = origin.url("/binary.m3u8");
    let segment = origin.url("/closed.ts");
    for address in [&closed, &segment] {
        let file = folder.file(address);
        std::fs::write(&file, b"#EXTM3U\nseg.ts\n").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
        assert!(std::fs::read(&file).is_err(), "run the tests without root");
    }
    std::fs::create_dir(folder.file(&folded)).unwrap();
    std::fs::write(folder.file(&binary), b"\xff\xfe").unwrap();
    origin.stop();

    // `whole` fails the test on a request that hangs.
    for address in [closed, folded, binary, segment] {
        let answer = Player::get(server.port(), &address);
        assert_eq!(answer.whole().0, 502, "{address}");
    }
}
