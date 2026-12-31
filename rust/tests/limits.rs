//! How large an answer may be, how many players are served at once and how
//! long a silent origin is waited for. And the codes a refused argument of the
//! C interface is answered with.

mod common;

use std::ffi::CString;
use std::io::Write;
use std::net::{Ipv4Addr, TcpStream};
use std::time::Duration;

use common::videos::answered;
use common::{denylist, eventually, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::ios;
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};
use serde_json::json;

const MIB: usize = 1024 * 1024;
const PLAYLIST_LIMIT: usize = 8 * MIB;
/// The file limit of these tests; the shipped one is 2 GiB.
const FILE_LIMIT: usize = 100;
const TOO_LARGE: &[u8] = b"rncv-core: origin answer too large";

fn server(folder: &Folder, patience: Duration) -> Server {
    let origin = Origin::with_patience(|| true, patience)
        .unwrap()
        .with_file_limit(FILE_LIMIT as u64);
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    Server::caching(0, origin, cache).unwrap()
}

/// A playlist of exactly `length` bytes: a header and one long comment.
fn playlist(length: usize) -> Vec<u8> {
    let mut text = b"#EXTM3U\n#".to_vec();
    text.resize(length, b'x');
    text
}

/// Answers `/<length>.<name>` with that many bytes: as a playlist or a file,
/// whole or as the part asked for, with or without saying how many.
fn origin() -> Upstream {
    Upstream::new(|head, stream| {
        let path = head.split(' ').nth(1).unwrap();
        let (length, name) = path[1..].split_once('.').unwrap();
        let length: usize = length.parse().unwrap();
        let body = if name.ends_with("m3u8") {
            playlist(length)
        } else {
            vec![b'x'; length]
        };
        if name.starts_with("unsaid") {
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n");
            for chunk in body.chunks(50.min(length.max(1))) {
                let _ = write!(stream, "{:x}\r\n", chunk.len());
                let _ = stream.write_all(chunk);
                let _ = stream.write_all(b"\r\n");
            }
            let _ = stream.write_all(b"0\r\n\r\n");
        } else if head.contains("range: bytes=0-99") {
            let total = length.max(1000);
            let range = format!("Content-Range: bytes 0-{}/{total}\r\n", length - 1);
            respond(stream, 206, &range, &body);
        } else {
            respond(stream, 200, "", &body);
        }
    })
}

fn ask(server: &Server, address: &str, headers: &str) -> Player {
    Player::ask(server.port(), "GET", &proxied(address), headers)
}

#[test]
fn answers_under_every_limit_are_served() {
    let origin = origin();
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(1));
    let (status, body) = ask(&server, &origin.url("/40.list.m3u8"), "").whole();
    assert_eq!((status, body.len()), (200, 40));
    let (status, body) = ask(&server, &origin.url("/40.seg.ts"), "").whole();
    assert_eq!((status, body), (200, vec![b'x'; 40]));
    eventually("both to be kept", || folder.names().len() == 2);
}

#[test]
fn a_playlist_of_eight_mebibytes_passes_and_one_byte_more_does_not() {
    let origin = origin();
    for name in ["said.m3u8", "unsaid.m3u8"] {
        let folder = Folder::new();
        let server = server(&folder, Duration::from_secs(10));
        let over = format!("/{}.{name}", PLAYLIST_LIMIT + 1);
        let (status, body) = ask(&server, &origin.url(&over), "").whole();
        assert_eq!((status, &body[..]), (502, TOO_LARGE), "{name}");
        assert_eq!(folder.names(), Vec::<String>::new(), "{name}");

        let exact = origin.url(&format!("/{PLAYLIST_LIMIT}.{name}"));
        let (status, body) = ask(&server, &exact, "").whole();
        assert_eq!((status, body.len()), (200, PLAYLIST_LIMIT), "{name}");
        eventually("the playlist to be kept", || folder.names().len() == 1);
    }
}

#[test]
fn a_file_of_the_limit_passes_and_one_byte_more_does_not() {
    let origin = origin();
    for range in ["", "Range: bytes=0-99\r\n"] {
        let folder = Folder::new();
        let server = server(&folder, Duration::from_secs(10));
        let over = origin.url(&format!("/{}.over.ts", FILE_LIMIT + 1));
        let (status, body) = ask(&server, &over, range).whole();
        assert_eq!((status, &body[..]), (502, TOO_LARGE), "{range:?}");
        settle();
        assert_eq!(folder.names(), Vec::<String>::new(), "{range:?}");

        let exact = origin.url(&format!("/{FILE_LIMIT}.exact.ts"));
        let (status, body) = ask(&server, &exact, range).whole();
        let expected = if range.is_empty() { 200 } else { 206 };
        assert_eq!((status, body.len()), (expected, FILE_LIMIT), "{range:?}");
        eventually("the file to be kept", || folder.names().len() == 1);
    }
}

#[test]
fn what_is_only_passed_on_has_the_same_limit() {
    let origin = origin();
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(10));
    // an open range is not kept, and neither is anything of a server without a cache
    let open = "Range: bytes=0-\r\n";
    let over = origin.url(&format!("/{}.over.ts", FILE_LIMIT + 1));
    let (status, body) = ask(&server, &over, open).whole();
    assert_eq!((status, &body[..]), (502, TOO_LARGE));
    let mut head = Player::ask(server.port(), "HEAD", &proxied(&over), "");
    assert_eq!(head.status(), 502);
    let exact = origin.url(&format!("/{FILE_LIMIT}.exact.ts"));
    let (status, body) = ask(&server, &exact, open).whole();
    assert_eq!((status, body.len()), (200, FILE_LIMIT));
    let unsaid = origin.url(&format!("/{}.unsaid.ts", 40 * FILE_LIMIT));
    let mut player = ask(&server, &unsaid, open);
    assert_eq!(player.status(), 200);
    let (body, complete) = player.finish();
    assert!(!complete);
    assert!(body.len() <= FILE_LIMIT);
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn an_answer_of_unsaid_length_is_cut_at_the_limit() {
    let origin = origin();
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(10));
    let address = origin.url(&format!("/{}.unsaid.ts", 40 * FILE_LIMIT));
    let mut player = ask(&server, &address, "");
    assert_eq!(player.status(), 200);
    let (body, complete) = player.finish();
    assert!(!complete);
    assert!(body.len() <= FILE_LIMIT, "{}", body.len());
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn the_sixty_fifth_player_waits_for_a_free_place() {
    let origin = origin();
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(10));
    let mut held: Vec<TcpStream> = (0..64)
        .map(|_| TcpStream::connect((Ipv4Addr::LOCALHOST, server.port())).unwrap())
        .collect();
    settle();
    let mut extra = ask(&server, &origin.url("/40.seg.ts"), "");
    settle();
    // nothing was done for it yet
    assert_eq!(origin.requests(), 0);
    held.pop();
    assert_eq!(extra.status(), 200);
    assert_eq!(extra.finish(), (vec![b'x'; 40], true));
}

#[test]
fn an_origin_that_sends_nothing_is_given_up_on() {
    let origin = Upstream::new(|_, _| std::thread::sleep(Duration::from_secs(3)));
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(1));
    for file in ["/a.ts", "/a.m3u8"] {
        let (status, _) = ask(&server, &origin.url(file), "").whole();
        assert_eq!(status, 502, "{file}");
    }
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn an_origin_that_stops_half_way_is_given_up_on() {
    let origin = Upstream::new(|_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 80\r\n\r\n#EXTM3U\n#x");
        std::thread::sleep(Duration::from_secs(3));
    });
    let folder = Folder::new();
    let server = server(&folder, Duration::from_secs(1));
    // a playlist is read whole before it is answered
    let (status, _) = ask(&server, &origin.url("/a.m3u8"), "").whole();
    assert_eq!(status, 502);
    // a file is passed on as it arrives, so its answer has begun: it is cut
    let mut player = ask(&server, &origin.url("/a.ts"), "");
    assert_eq!(player.status(), 200);
    let (_, complete) = player.finish();
    assert!(!complete);
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}

/// The numbers are written out: the app knows the codes by their value.
#[test]
fn a_refused_argument_of_the_c_interface_keeps_its_code() {
    let folder = Folder::new();
    let path = CString::new(folder.0.to_str().unwrap()).unwrap();
    let relative = CString::new("cache").unwrap();
    let not_utf8 = CString::new([b'/', 0xff, 0xfe]).unwrap();
    let (good, null) = (path.as_ptr(), std::ptr::null());
    let refused = json!({"code": -1, "error": "bad-argument"});

    // SAFETY: every pointer is null or a string that outlives the calls.
    unsafe {
        // a port out of range, and a folder that names no place
        assert_eq!(ios::rncv_core_start(70_000), -1);
        for serve in [ios::rncv_core_serve, ios::rncv_core_serve_guarded] {
            assert_eq!(serve(70_000, good, good), -1);
            assert_eq!(serve(0, relative.as_ptr(), good), -1);
        }

        for bad in [null, not_utf8.as_ptr()] {
            for serve in [ios::rncv_core_serve, ios::rncv_core_serve_guarded] {
                assert_eq!(serve(0, bad, good), -1);
                assert_eq!(serve(0, good, bad), -1);
            }
            assert_eq!(ios::rncv_core_index_register(bad, good), -1);
            assert_eq!(ios::rncv_core_index_register(good, bad), -1);

            for entry in [
                ios::rncv_core_lookup,
                ios::rncv_core_remove_url,
                ios::rncv_core_prefetch_window,
                ios::rncv_core_prefetch_add,
                ios::rncv_core_prefetch_segment_count,
                ios::rncv_core_signing_params,
                ios::rncv_core_allow_private_hosts,
            ] {
                assert_eq!(answered(entry(bad)), refused);
            }

            // the older calls answer with nothing
            for entry in [
                ios::rncv_core_index_remove,
                ios::rncv_core_eviction_protect,
                ios::rncv_core_prefetch,
                ios::rncv_core_key_rules,
                ios::rncv_core_origin_headers,
                ios::rncv_core_explain_key,
            ] {
                assert!(entry(bad).is_null());
            }
            assert!(ios::rncv_core_cancel(bad, 0).is_null());
            assert!(ios::rncv_core_index_start(bad, 0, 0.0, 1).is_null());
            assert!(ios::rncv_core_eviction_reply(1.0, bad).is_null());
            assert!(ios::rncv_core_log_configure(bad, 1.0).is_null());
        }
    }
}
