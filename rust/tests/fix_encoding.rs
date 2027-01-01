//! An origin that compresses although asked not to: the player gets the body
//! itself, and only a body that arrived whole is kept.

mod common;

use std::io::Write;

use common::{addresses, caching, eventually, respond, settle, Folder, Player, Upstream};
use flate2::write::{GzEncoder, ZlibEncoder};
use flate2::Compression;
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

const MEDIA: &str = "#EXTM3U\n#EXTINF:2,\nseg0.ts\n#EXT-X-ENDLIST\n";

fn gzip(body: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(body).unwrap();
    encoder.finish().unwrap()
}

fn zlib(body: &[u8]) -> Vec<u8> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(body).unwrap();
    encoder.finish().unwrap()
}

fn segment() -> Vec<u8> {
    (0..200_000u32).map(|n| (n % 253) as u8).collect()
}

fn packed(head: &str, stream: &mut std::net::TcpStream) {
    let path = head.split(' ').nth(1).unwrap();
    let gz = "Content-Encoding: gzip\r\n";
    match path {
        "/index.m3u8" => respond(stream, 200, gz, &gzip(MEDIA.as_bytes())),
        "/seg0.ts" => respond(stream, 200, gz, &gzip(&segment())),
        "/seg1.ts" => respond(
            stream,
            200,
            "Content-Encoding: deflate\r\n",
            &zlib(&segment()),
        ),
        // whole compressed answers of half a compressed file
        "/cut.ts" => respond(stream, 200, gz, &gzip(&segment())[..400]),
        "/cutz.ts" => {
            let whole = zlib(&segment());
            respond(
                stream,
                200,
                "Content-Encoding: deflate\r\n",
                &whole[..whole.len() - 6],
            )
        }
        _ => respond(stream, 404, "", b""),
    }
}

#[test]
fn unpacks_a_playlist_and_keeps_it_for_offline() {
    let origin = Upstream::new(packed);
    let folder = Folder::new();
    let address = origin.url("/index.m3u8");
    let first = caching(folder.0.clone());
    assert_eq!(addresses(first.port(), &address).len(), 1);
    eventually("the playlist", || folder.file(&address).is_file());
    assert_eq!(
        std::fs::read(folder.file(&address)).unwrap(),
        MEDIA.as_bytes()
    );
}

#[test]
fn unpacks_segments_and_keeps_the_unpacked_bytes() {
    let origin = Upstream::new(packed);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    for path in ["/seg0.ts", "/seg1.ts"] {
        let address = origin.url(path);
        let mut player = Player::get(server.port(), &address);
        assert_eq!(player.status(), 200);
        assert_eq!(player.header("content-encoding"), None, "{path}");
        assert!(player.finish() == (segment(), true), "{path}");
        eventually("the file", || folder.file(&address).is_file());
        assert!(std::fs::read(folder.file(&address)).unwrap() == segment());
    }
}

#[test]
fn unpacks_an_answer_that_is_passed_through() {
    let origin = Upstream::new(packed);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let target = common::proxied(&origin.url("/seg0.ts"));
    let player = Player::ask(server.port(), "GET", &target, "Range: bytes=0-\r\n");
    assert_eq!(player.header("content-encoding"), None);
    assert!(player.finish() == (segment(), true));
    let mut head = Player::ask(server.port(), "HEAD", &target, "Range: bytes=0-\r\n");
    assert_eq!(head.status(), 200);
    assert_eq!(head.header("content-encoding"), None);
}

#[test]
fn keeps_nothing_of_a_compressed_body_that_is_cut_short() {
    let origin = Upstream::new(packed);
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    for path in ["/cut.ts", "/cutz.ts"] {
        let mut player = Player::get(server.port(), &origin.url(path));
        assert_eq!(player.status(), 200);
        assert!(!player.finish().1, "{path}");
    }
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}

#[test]
fn stops_a_body_that_unpacks_past_the_limit() {
    let origin = Upstream::new(|_, stream| {
        let bomb = gzip(&vec![0; 8 << 20]);
        respond(stream, 200, "Content-Encoding: gzip\r\n", &bomb);
    });
    let folder = Folder::new();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: Vec::new(),
    };
    let limited = Origin::platform().unwrap().with_file_limit(1 << 20);
    let server = Server::caching(0, limited, cache).unwrap();
    let mut player = Player::get(server.port(), &origin.url("/bomb.ts"));
    assert_eq!(player.status(), 200);
    let (body, complete) = player.finish();
    assert!(!complete && body.len() <= 1 << 20, "{}", body.len());
    settle();
    assert!(folder.names().is_empty(), "{:?}", folder.names());
}
