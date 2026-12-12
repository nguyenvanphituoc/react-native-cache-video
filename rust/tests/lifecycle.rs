//! Starting and stopping: bad ports, requests in flight, and an origin that
//! never answers.

mod common;

use std::ffi::CString;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{caching, denylist, eventually, gate, respond, wait_at, Folder, Player, Upstream};
use rncv_core::ios::{rncv_core_serve, rncv_core_start, rncv_core_stop};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};
use rncv_core::{INVALID_ARGUMENT, NO_SERVER};

#[test]
fn a_port_out_of_range_is_refused() {
    let folder = Folder::new();
    let cache = CString::new(folder.0.to_str().unwrap()).unwrap();
    let list = CString::new("token\n").unwrap();
    for port in [-1, 65_536, i32::MIN, i32::MAX] {
        assert_eq!(rncv_core_start(port), INVALID_ARGUMENT, "{port}");
        // SAFETY: both strings outlive the call.
        let answer = unsafe { rncv_core_serve(port, cache.as_ptr(), list.as_ptr()) };
        assert_eq!(answer, INVALID_ARGUMENT, "{port}");
    }

    // Nothing broke: a start still works, and a taken port is an error code.
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = i32::from(taken.local_addr().unwrap().port());
    assert_eq!(rncv_core_start(port), NO_SERVER);
    assert!(rncv_core_start(0) > 0);
    rncv_core_stop();
}

#[test]
fn stopping_answers_the_requests_in_flight_and_a_new_start_serves_them() {
    let (open, closed) = gate();
    let asked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&asked);
    let upstream = Upstream::new(move |head, stream| {
        let first = count.fetch_add(1, Ordering::SeqCst) < 3;
        if first && head.contains("half") {
            let _ = stream.write_all(b"HTTP/1.1 200 X\r\nContent-Length: 8\r\n\r\nfour");
            wait_at(&closed);
        } else if first {
            // No answer at all while the server stops.
            wait_at(&closed);
        } else {
            respond(stream, 200, "", b"#EXTM3U\nwhole");
        }
    });
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let port = server.port();

    let addresses = ["/half.ts", "/silent.ts", "/silent.m3u8"].map(|path| upstream.url(path));
    let mut half = Player::get(port, &addresses[0]);
    half.read_at_least(4);
    let mut segment = Player::get(port, &addresses[1]);
    let mut playlist = Player::get(port, &addresses[2]);
    eventually("the origin to be asked", || {
        asked.load(Ordering::SeqCst) == 3
    });

    let started = Instant::now();
    drop(server);
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "stop waited on the origin"
    );

    assert_eq!(segment.status(), 503);
    assert!(segment.finish().1, "the 503 arrives whole");
    assert_eq!(playlist.status(), 503);
    assert!(playlist.finish().1, "the 503 arrives whole");
    // This one had its status already: the transfer ends, short.
    assert_eq!(half.status(), 200);
    let (body, complete) = half.finish();
    assert_eq!((body.as_slice(), complete), (&b"four"[..], false));
    drop(open);

    // The same port serves again, and nothing half-written is served.
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    let _server = Server::caching(port, Origin::platform().unwrap(), cache).unwrap();
    for address in &addresses[..2] {
        assert_eq!(
            Player::get(port, address).whole(),
            (200, b"#EXTM3U\nwhole".to_vec())
        );
    }
    assert_eq!(Player::get(port, &addresses[2]).whole().0, 200);
}

#[test]
fn stopping_closes_a_connection_that_waits_for_a_request() {
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let upstream = Upstream::serving(200, b"abc");
    let mut kept_alive = std::net::TcpStream::connect(("127.0.0.1", server.port())).unwrap();
    write!(
        kept_alive,
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        common::proxied(&upstream.url("/a.ts"))
    )
    .unwrap();
    let mut first = [0u8; 4];
    std::io::Read::read_exact(&mut kept_alive, &mut first).unwrap();

    drop(server);

    kept_alive
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut rest = Vec::new();
    std::io::Read::read_to_end(&mut kept_alive, &mut rest).expect("the connection ends");
}

#[test]
fn an_origin_that_never_answers_ends_in_an_error_status() {
    let (open, closed) = gate();
    let upstream = Upstream::new(move |_, _| wait_at(&closed));
    let folder = Folder::new();
    let origin = Origin::with_patience(|| true, Duration::from_millis(200)).unwrap();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    let server = Server::caching(0, origin, cache).unwrap();
    let port = server.port();

    for (path, range) in [
        ("/a.ts", ""),
        ("/a.m3u8", ""),
        // An open range goes straight to the origin.
        ("/b.ts", "Range: bytes=1-\r\n"),
    ] {
        let target = common::proxied(&upstream.url(path));
        let mut player = Player::ask(port, "GET", &target, range);
        assert_eq!(player.status(), 502, "{path}");
    }
    assert!(folder.names().is_empty(), "{:?}", folder.names());
    drop(open);
}
