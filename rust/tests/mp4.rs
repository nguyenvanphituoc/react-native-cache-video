//! A plain MP4: downloaded whole and once, kept under the same names as any
//! file, and a range of it (a seek) is cut from the file.

mod common;

use std::io::Write;
use std::net::TcpStream;
use std::sync::Arc;
use std::time::Duration;

use common::{caching, eventually, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

const MIB: usize = 1024 * 1024;

fn video(len: usize) -> Arc<Vec<u8>> {
    Arc::new((0..len).map(|i| (i % 251) as u8).collect())
}

/// An origin that holds `body` and answers every request with all of it.
fn origin(body: Arc<Vec<u8>>) -> Upstream {
    Upstream::new(move |head, stream| {
        assert!(!head.to_lowercase().contains("range:"), "{head}");
        respond(stream, 200, "Content-Type: video/mp4\r\n", &body)
    })
}

fn get(port: u16, address: &str) -> (u16, Vec<u8>) {
    Player::get(port, address).whole()
}

/// Status, `Content-Range` and body of one ranged request.
fn ranged(port: u16, address: &str, range: &str) -> (u16, Option<String>, Vec<u8>) {
    let header = format!("Range: {range}\r\n");
    let mut player = Player::ask(port, "GET", &proxied(address), &header);
    let status = player.status();
    let content_range = player.header("content-range").map(String::from);
    let (body, complete) = player.finish();
    assert!(complete, "short transfer");
    (status, content_range, body)
}

fn kept(folder: &Folder, address: &str, len: usize) {
    let file = folder.file(address);
    eventually("the file to be kept", || {
        std::fs::metadata(&file).is_ok_and(|about| about.len() == len as u64)
    });
}

#[test]
fn serves_a_1_mib_mp4_and_keeps_one_file_named_as_an_hls_file() {
    let body = video(MIB);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let (status, got) = get(server.port(), &address);
    assert_eq!(status, 200);
    assert!(got == *body);
    kept(&folder, &address, MIB);
    let name = folder.file(&address);
    assert_eq!(
        folder.names(),
        [name.file_name().unwrap().to_str().unwrap()]
    );
}

#[test]
fn an_empty_file_is_served_and_not_kept_a_file_of_the_limit_is_kept_and_the_query_is_a_key() {
    let folder = Folder::new();
    let upstream = origin(video(0));
    let server = caching(folder.0.clone());
    let (status, got) = get(server.port(), &upstream.url("/empty.mp4"));
    assert_eq!((status, got.len()), (200, 0));
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());

    let body = video(5000);
    let upstream = origin(Arc::clone(&body));
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: common::denylist(),
    };
    let limited = Origin::platform().unwrap().with_file_limit(5000);
    let server = Server::caching(0, limited, cache).unwrap();
    let address = upstream.url("/limit.mp4?id=7&token=secret");
    let (status, got) = get(server.port(), &address);
    assert_eq!(status, 200);
    assert!(got == *body);
    kept(&folder, &address, 5000);
    // The query is in the key, so another query is another file; it is not in
    // the file name as a query.
    assert!(folder.names().iter().all(|name| !name.contains('?')));
    assert_ne!(
        folder.file(&address),
        folder.file(&upstream.url("/limit.mp4?id=8&token=secret"))
    );
    assert_eq!(
        folder.file(&address),
        folder.file(&upstream.url("/limit.mp4?id=7&token=other"))
    );
}

#[test]
fn passes_a_404_through_and_does_not_store_a_page_as_video() {
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let missing = Upstream::serving(404, b"nothing here");
    let (status, _) = get(server.port(), &missing.url("/clip.mp4"));
    assert_eq!(status, 404);

    let page = Upstream::new(|_, stream| {
        respond(
            stream,
            200,
            "Content-Type: text/html\r\n",
            b"<html>sign in</html>",
        )
    });
    let (status, got) = get(server.port(), &page.url("/clip.mp4"));
    assert_ne!(status, 200);
    assert!(!String::from_utf8_lossy(&got).contains("<html>"));
    let (status, _, _) = ranged(server.port(), &page.url("/clip.mp4"), "bytes=0-3");
    assert_ne!(status, 206);
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn the_second_request_is_served_from_the_file() {
    let body = video(MIB);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    assert_eq!(get(server.port(), &address).0, 200);
    kept(&folder, &address, MIB);
    let (status, got) = get(server.port(), &address);
    assert_eq!(status, 200);
    assert!(got == *body);
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn a_cut_download_is_not_kept_and_the_next_request_fetches_again() {
    let body = video(MIB);
    let full = Arc::clone(&body);
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counted = Arc::clone(&calls);
    let upstream = Upstream::new(move |_, stream: &mut TcpStream| {
        if counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 0 {
            let head = format!(
                "HTTP/1.1 200 X\r\nContent-Length: {MIB}\r\nContent-Type: video/mp4\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(&full[..300]);
        } else {
            respond(stream, 200, "Content-Type: video/mp4\r\n", &full);
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let mut player = Player::get(server.port(), &address);
    player.status();
    let (_, complete) = player.finish();
    assert!(!complete);
    settle();
    assert_eq!(folder.names(), Vec::<String>::new());

    let (status, got) = get(server.port(), &address);
    assert_eq!(status, 200);
    assert!(got == *body);
    assert_eq!(upstream.requests(), 2);
    kept(&folder, &address, MIB);
}

#[test]
fn a_range_is_answered_with_206_and_the_whole_file_is_kept_after_one_fetch() {
    let body = video(MIB);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    let (status, range, got) = ranged(server.port(), &address, "bytes=1000-1999");
    assert_eq!(status, 206);
    assert_eq!(range.as_deref(), Some("bytes 1000-1999/1048576"));
    assert!(got == body[1000..2000]);
    kept(&folder, &address, MIB);
    assert_eq!(upstream.requests(), 1);
    assert_eq!(folder.names().len(), 1);
}

#[test]
fn the_edges_of_a_range_are_the_first_byte_the_last_byte_and_416() {
    let body = video(MIB);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");
    let last = MIB - 1;

    // Once from the download and once from the file.
    for round in 0..2 {
        let (status, _, got) = ranged(server.port(), &address, "bytes=0-0");
        assert_eq!((status, got), (206, vec![body[0]]), "round {round}");
        let (status, range, got) = ranged(server.port(), &address, "bytes=-1");
        assert_eq!((status, got), (206, vec![body[last]]), "round {round}");
        assert_eq!(range, Some(format!("bytes {last}-{last}/{MIB}")));
        let (status, range, _) = ranged(server.port(), &address, "bytes=1048576-");
        assert_eq!(status, 416, "round {round}");
        assert_eq!(range.as_deref(), Some("bytes */1048576"));
        let (status, _, got) = ranged(server.port(), &address, "bytes=1048000-");
        assert_eq!((status, got.len()), (206, MIB - 1048000));
        kept(&folder, &address, MIB);
    }
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn a_range_that_cannot_be_read_gets_the_whole_file_by_one_rule() {
    let body = video(4096);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    // Unreadable, reversed and several ranges: the whole file, with 200.
    for range in [
        "bytes=abc",
        "bytes=5-2",
        "bytes=0-1,5-6",
        "items=1-2",
        "bytes=-",
    ] {
        let (status, _, got) = ranged(server.port(), &address, range);
        assert_eq!(status, 200, "{range}");
        assert!(got == *body, "{range}");
    }
    // A readable range past the end is 416, never a crash.
    let (status, _, _) = ranged(server.port(), &address, "bytes=9999-10000");
    assert_eq!(status, 416);
    assert_eq!(upstream.requests(), 1);
}

#[test]
fn a_range_is_answered_from_the_file_with_the_origin_down() {
    let body = video(MIB);
    let upstream = origin(Arc::clone(&body));
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");

    assert_eq!(get(server.port(), &address).0, 200);
    kept(&folder, &address, MIB);
    upstream.stop();

    let (status, range, got) = ranged(server.port(), &address, "bytes=500000-500999");
    assert_eq!(status, 206);
    assert_eq!(range.as_deref(), Some("bytes 500000-500999/1048576"));
    assert!(got == body[500000..501000]);
}

#[test]
fn two_requests_for_the_same_file_make_one_fetch() {
    let body = video(MIB);
    let slow = Arc::clone(&body);
    let upstream = Upstream::new(move |_, stream| {
        std::thread::sleep(Duration::from_millis(300));
        respond(stream, 200, "Content-Type: video/mp4\r\n", &slow)
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = upstream.url("/clip.mp4");
    let port = server.port();

    let first = {
        let address = address.clone();
        std::thread::spawn(move || get(port, &address))
    };
    let second = {
        let address = address.clone();
        std::thread::spawn(move || ranged(port, &address, "bytes=10-19"))
    };
    let (status, got) = first.join().unwrap();
    assert_eq!(status, 200);
    assert!(got == *body);
    let (status, _, got) = second.join().unwrap();
    assert_eq!(status, 206);
    assert!(got == body[10..20]);
    assert_eq!(upstream.requests(), 1);
}
