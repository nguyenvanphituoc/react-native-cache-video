//! The server: loopback only, GET and HEAD, no header of the player's
//! connection passed on, one decoding of the origin parameter, and bad request
//! heads that do not stop it.

mod common;

use std::ffi::CString;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpStream, UdpSocket};
use std::time::Duration;

use common::{caching, eventually, proxied, respond, Folder, Player, Upstream};
use rncv_core::ios::{rncv_core_serve, rncv_core_start, rncv_core_stop};

fn serving() -> Upstream {
    Upstream::new(|_, stream| respond(stream, 200, "", b"bytes"))
}

#[test]
fn answers_get_and_head_and_passes_no_header_of_the_players_connection_on() {
    let origin = serving();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/seg.ts");
    let target = proxied(&address);
    let headers = "Connection: X-Named\r\nX-Named: secret\r\nKeep-Alive: timeout=5\r\n\
                   Proxy-Authorization: Basic x\r\nProxy-Connection: keep-alive\r\n\
                   TE: trailers\r\nUpgrade: h2c\r\nIf-None-Match: \"e\"\r\n\
                   Accept-Encoding: gzip\r\nUser-Agent: player/1\r\n";

    // HEAD of a file that is not cached asks the origin and keeps nothing.
    let mut head = Player::ask(server.port(), "HEAD", &target, headers);
    assert_eq!(head.status(), 200);
    assert_eq!(head.header("content-length"), Some("5"));
    assert!(origin.head(0).starts_with("HEAD /seg.ts "));
    assert!(folder.names().is_empty());

    let get = Player::ask(server.port(), "GET", &target, headers);
    assert_eq!(get.whole(), (200, b"bytes".to_vec()));

    for index in 0..2 {
        let seen = origin.head(index).to_ascii_lowercase();
        for name in [
            "x-named",
            "keep-alive:",
            "proxy-",
            "te:",
            "upgrade",
            "if-none-match",
            "connection:",
            "gzip",
        ] {
            assert!(!seen.contains(name), "{name} reached the origin: {seen}");
        }
        // the origin's own host, not the one the player asked
        assert_eq!(seen.matches("host:").count(), 1);
        assert!(seen.contains(&format!("host: 127.0.0.1:{}\r\n", origin.port)));
        assert!(seen.contains("user-agent: player/1\r\n"));
    }

    // HEAD of the cached file answers from disk.
    eventually("the file", || folder.file(&address).is_file());
    let mut head = Player::ask(server.port(), "HEAD", &target, "");
    assert_eq!(head.status(), 200);
    assert_eq!(head.header("content-length"), Some("5"));
    assert_eq!(head.finish().0, b"");
    assert_eq!(origin.requests(), 2);

    let playlist = proxied(&origin.url("/list.m3u8"));
    let mut head = Player::ask(server.port(), "HEAD", &playlist, "");
    assert_eq!(head.status(), 200);
}

#[test]
fn listens_on_the_loopback_address_only() {
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, server.port())).is_ok());

    // The address this machine has on its network; no packet is sent.
    let probe = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).unwrap();
    let outside = probe
        .connect("192.0.2.1:9")
        .ok()
        .and_then(|()| probe.local_addr().ok());
    match outside {
        Some(outside) if !outside.ip().is_loopback() => {
            let target = std::net::SocketAddr::new(outside.ip(), server.port());
            assert!(TcpStream::connect_timeout(&target, Duration::from_secs(2)).is_err());
        }
        _ => eprintln!("no network address: only the loopback side was checked"),
    }
}

#[test]
fn refuses_other_methods_a_missing_origin_and_an_origin_that_is_not_http() {
    let origin = serving();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let target = proxied(&origin.url("/seg.ts"));

    for method in ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"] {
        let mut player = Player::ask(server.port(), method, &target, "Content-Length: 0\r\n");
        assert_eq!(player.status(), 405, "{method}");
        assert_eq!(player.header("allow"), Some("GET, HEAD"));
    }
    for target in [
        "/seg.ts".to_string(),
        "/seg.ts?other=1".to_string(),
        proxied("ftp://127.0.0.1/seg.ts"),
        proxied("file:///etc/hosts"),
        proxied("seg.ts"),
    ] {
        let (status, _) = Player::ask(server.port(), "GET", &target, "").whole();
        assert_eq!(status, 400, "{target}");
    }
    assert_eq!(origin.requests(), 0);
}

#[test]
fn decodes_the_origin_parameter_once() {
    let origin = serving();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let address = origin.url("/a%2520b%20c.ts?x=%26y%3D1&z=a%252Bb");

    let (status, _) = Player::get(server.port(), &address).whole();
    assert_eq!(status, 200);
    assert!(
        origin
            .head(0)
            .starts_with("GET /a%2520b%20c.ts?x=%26y%3D1&z=a%252Bb "),
        "{}",
        origin.head(0)
    );
}

/// What the server sends for these bytes, after which the client stops.
fn raw(port: u16, request: &[u8]) -> String {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    // The server may close while this is still being written.
    let _ = stream.write_all(request);
    let _ = stream.shutdown(Shutdown::Write);
    let mut answer = Vec::new();
    if let Err(error) = stream.read_to_end(&mut answer) {
        assert_ne!(error.kind(), std::io::ErrorKind::WouldBlock, "no answer");
    }
    String::from_utf8_lossy(&answer).into_owned()
}

#[test]
fn closes_or_refuses_a_bad_request_head_and_keeps_serving() {
    let origin = serving();
    let folder = Folder::new();
    let server = caching(folder.0.clone());
    let long = "a".repeat(200 * 1024);

    for request in [
        format!("GET /{long} HTTP/1.1\r\n\r\n"),
        format!("GET / HTTP/1.1\r\nX-Long: {long}\r\n\r\n"),
        "GET /seg.ts HTTP/1.1\r\nHost: 127".to_string(),
        "GET /se".to_string(),
        "\0\0\0\r\n\r\n".to_string(),
    ] {
        let answer = raw(server.port(), request.as_bytes());
        assert!(
            answer.is_empty() || answer.starts_with("HTTP/1.1 400 "),
            "{answer:.80}"
        );
    }
    assert_eq!(
        Player::get(server.port(), &origin.url("/seg.ts")).whole(),
        (200, b"bytes".to_vec())
    );
}

/// The entry points the apps call: one server, and a plain start (the demo's
/// own requests) does not take the place of the caching one.
#[test]
fn keeps_the_caching_server_through_a_plain_start() {
    let folder = Folder::new();
    let path = CString::new(folder.0.to_str().unwrap()).unwrap();
    let relative = CString::new("cache").unwrap();
    let denylist = CString::new("token\n").unwrap();

    // SAFETY: every pointer is null or a live CString.
    unsafe {
        assert_eq!(rncv_core_serve(0, std::ptr::null(), denylist.as_ptr()), -1);
        assert_eq!(rncv_core_serve(0, relative.as_ptr(), denylist.as_ptr()), -1);
        assert_eq!(rncv_core_serve(70000, path.as_ptr(), denylist.as_ptr()), -1);
        let port = rncv_core_serve(0, path.as_ptr(), denylist.as_ptr());
        assert!(port > 0);
        assert_eq!(rncv_core_start(0), port);

        rncv_core_stop();
        let gone = TcpStream::connect((Ipv4Addr::LOCALHOST, port as u16));
        eventually("the port is free", || {
            TcpStream::connect((Ipv4Addr::LOCALHOST, port as u16)).is_err()
        });
        drop(gone);
        assert!(rncv_core_start(0) > 0);
        rncv_core_stop();
    }
}
