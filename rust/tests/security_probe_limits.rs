//! Security probes of the running core: the limits an outsider can push on, and
//! path tricks in the origin address. See security_probe.rs and
//! docs/baseline/rust-security-test.md.

mod common;

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

use common::{denylist, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::origin::Origin;
use rncv_core::server::{Cache, Server};

fn cache(folder: &Folder) -> Cache {
    Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    }
}

fn guarded(folder: &Folder) -> Server {
    Server::guarded(0, Origin::platform().unwrap(), cache(folder)).unwrap()
}

fn caching(folder: &Folder, origin: Origin) -> Server {
    Server::caching(0, origin, cache(folder)).unwrap()
}

fn ask(port: u16, method: &str, target: &str, headers: &str) -> (u16, Vec<u8>) {
    let mut player = Player::ask(port, method, target, headers);
    let status = player.status();
    // not `whole()`: the answer to a HEAD has a length and no body
    (status, player.finish().0)
}

/// The origin answers every request with `bytes`.
fn bytes_origin() -> Upstream {
    Upstream::new(|_, stream| respond(stream, 200, "", b"bytes"))
}

// --- limits -----------------------------------------------------------------------

#[test]
fn an_origin_that_floods_is_cut_at_the_limits() {
    // a playlist over 8 MiB
    let big = Upstream::new(|_, stream| {
        let body = vec![b'#'; 9 * 1024 * 1024];
        respond(stream, 200, "", &body);
    });
    let folder = Folder::new();
    let server = caching(&folder, Origin::platform().unwrap().with_file_limit(10_000));
    let (status, _) = ask(server.port(), "GET", &proxied(&big.url("/video.m3u8")), "");
    assert_eq!(status, 502, "a playlist over 8 MiB");

    // a file whose announced length is over the limit: refused before a byte is kept
    let announced = Upstream::new(|_, stream| {
        let _ = stream.write_all(
            b"HTTP/1.1 200 OK\r\nContent-Length: 4000000000\r\nConnection: close\r\n\r\nxxxx",
        );
    });
    let (status, body) = ask(
        server.port(),
        "GET",
        &proxied(&announced.url("/seg.ts")),
        "",
    );
    assert_eq!(
        (status, &body[..]),
        (502, &b"rncv-core: origin answer too large"[..])
    );

    // a file with no length that grows past the limit: never completes, nothing kept
    let endless = Upstream::new(|_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
        let chunk = [b'x'; 4096];
        for _ in 0..64 {
            if stream.write_all(&chunk).is_err() {
                break;
            }
        }
    });
    let mut player = Player::ask(server.port(), "GET", &proxied(&endless.url("/seg2.ts")), "");
    let _ = player.status();
    let (body, complete) = player.finish();
    assert!(
        !complete || body.len() <= 10_000,
        "an endless answer was kept whole ({} bytes)",
        body.len()
    );
    settle();
    assert_eq!(
        folder
            .names()
            .iter()
            .filter(|n| !n.ends_with(".core.part"))
            .count(),
        0,
        "{:?}",
        folder.names()
    );
}

/// Opens `count` connections that send nothing.
fn idle(port: u16, count: usize) -> Vec<TcpStream> {
    (0..count)
        .map(|_| TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap())
        .collect()
}

#[test]
fn idle_connections_use_up_the_slots_and_give_them_back() {
    let origin = bytes_origin();
    let folder = Folder::new();
    let server = guarded(&folder);
    let port = server.port();
    let secret = server.secret().unwrap().to_string();
    let target = format!("{}&__rncv_secret={secret}", proxied(&origin.url("/seg.ts")));
    let held = idle(port, 70);
    settle();
    // With every slot taken by a stranger, the player waits (a recorded finding:
    // an app on the device can hold the 64 slots for the head timeout, 15 s).
    let start = Instant::now();
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    write!(
        stream,
        "GET {target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut buffer = [0u8; 64];
    let waited = stream.read(&mut buffer).is_err();
    drop(held);
    // After the strangers leave, the server answers again, at once.
    let mut rest = Vec::new();
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .unwrap();
    let _ = stream.read_to_end(&mut rest);
    let (status, body) = ask(port, "GET", &target, "");
    assert_eq!((status, &body[..]), (200, &b"bytes"[..]));
    eprintln!(
        "the player waited while 70 idle connections held the slots: {waited} (probe took {:?})",
        start.elapsed()
    );
    assert!(server.is_alive());
}

#[test]
fn a_head_over_the_limit_is_cut_and_the_server_goes_on() {
    let folder = Folder::new();
    let server = guarded(&folder);
    let port = server.port();
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let junk = "a".repeat(40 * 1024);
    let _ = write!(
        stream,
        "GET /x HTTP/1.1\r\nHost: x\r\nX-Junk: {junk}\r\n\r\n"
    );
    let mut answer = Vec::new();
    let _ = stream.read_to_end(&mut answer);
    assert!(!String::from_utf8_lossy(&answer).starts_with("HTTP/1.1 200"));
    // a thousand small headers, a slow head that never ends
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    let _ = write!(stream, "GET /x HTTP/1.1\r\nHost: x\r\n");
    drop(stream);
    assert_eq!(ask(port, "GET", "/x", "").0, 403);
    assert!(server.is_alive());
}

// --- path tricks ------------------------------------------------------------------

/// Every path under `folder`, relative to it.
fn tree(folder: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending = vec![folder.to_path_buf()];
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                pending.push(path.clone());
            }
            found.push(
                path.strip_prefix(folder)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    found.sort();
    found
}

#[test]
fn path_tricks_in_the_origin_address_cannot_leave_the_cache_folder() {
    let origin = bytes_origin();
    let outer = Folder::new();
    let inner = outer.0.join("cache");
    std::fs::create_dir_all(&inner).unwrap();
    let before_outer = tree(&outer.0);
    let server = Server::caching(
        0,
        Origin::platform().unwrap(),
        Cache {
            folder: inner.clone(),
            denylist: denylist(),
        },
    )
    .unwrap();
    let long = "a".repeat(400);
    let paths = [
        "/../../../etc/passwd".to_string(),
        "/..%2f..%2f..%2fetc%2fpasswd".to_string(),
        "/%2e%2e/%2e%2e/x.ts".to_string(),
        "/a.ts/../../x.ts".to_string(),
        "/x.%2e%2e%2f%2e%2e%2fescape".to_string(),
        "/x./../escape".to_string(),
        "/x.t%2fs".to_string(),
        "/x.t\\s".to_string(),
        "/x.ts%00.m4s".to_string(),
        "/x.ts%00/../../escape".to_string(),
        format!("/{long}.ts"),
        format!("/x.{long}"),
        "/x.ts?a=../../escape".to_string(),
        "/x.ts?a=%2e%2e%2fescape&b=%00".to_string(),
        "/x.ts#/../../escape".to_string(),
        "/\u{202e}x.ts".to_string(),
        "/x.:".to_string(),
        "/.".to_string(),
        "/..".to_string(),
        "/".to_string(),
    ];
    for path in &paths {
        let address = format!("{}{path}", origin.url(""));
        for range in ["", "Range: bytes=0-2\r\n", "Range: bytes=0-2/../../x\r\n"] {
            let (status, _) = ask(server.port(), "GET", &proxied(&address), range);
            assert!(status < 600, "{address}");
        }
    }
    settle();
    // nothing was written beside the cache folder, nor in a folder below it
    assert_eq!(
        tree(&outer.0)
            .into_iter()
            .filter(|p| p != "cache" && !p.starts_with("cache/"))
            .collect::<Vec<_>>(),
        before_outer
            .into_iter()
            .filter(|p| p != "cache")
            .collect::<Vec<_>>()
    );
    for name in tree(&inner) {
        assert!(!name.contains('/') && !name.contains(".."), "{name}");
        assert!(name.starts_with("react-native-cache-video-"), "{name}");
    }
    assert!(!Path::new("/etc/passwd.core.part").exists());
}
