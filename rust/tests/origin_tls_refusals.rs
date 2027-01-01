//! What the origin client refuses without a device: addresses it will not
//! connect to, and a platform that never gave its network stack.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::Arc;

use rncv_core::origin::{Guard, Origin, OriginError, Relay, SILENCE};
use rncv_core::server::Server;

/// A listener that nothing should reach.
struct Trap(TcpListener);

impl Trap {
    fn new() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        Self(listener)
    }

    fn port(&self) -> u16 {
        self.0.local_addr().unwrap().port()
    }

    fn was_reached(&self) -> bool {
        self.0.accept().is_ok()
    }
}

/// Status and body of one `GET` of the server.
fn get(port: u16, target: &str) -> (u16, String) {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
    write!(
        stream,
        "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    let status = answer.split(' ').nth(1).unwrap().parse().unwrap();
    let body = answer.split_once("\r\n\r\n").unwrap().1.to_string();
    (status, body)
}

fn proxied(address: &str) -> String {
    let encoded: String = address.bytes().map(|byte| format!("%{byte:02X}")).collect();
    format!("/video.m3u8?__hls_origin_url={encoded}")
}

/// An origin that answers one request with a fixed body.
fn plain_origin() -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut head = [0u8; 4096];
        let _ = stream.read(&mut head).unwrap();
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\n#EXTM3U")
            .unwrap();
    });
    port
}

#[test]
fn passes_an_http_origin_through() {
    let server = Server::start(0, Origin::platform().unwrap()).unwrap();
    let address = format!("http://127.0.0.1:{}/video.m3u8", plain_origin());
    assert_eq!(
        get(server.port(), &proxied(&address)),
        (200, "#EXTM3U".to_string())
    );
}

#[test]
fn refuses_addresses_that_are_not_web_addresses_without_connecting() {
    let server = Server::start(0, Origin::platform().unwrap()).unwrap();
    let trap = Trap::new();
    let port = trap.port();
    for address in [
        format!("ftp://127.0.0.1:{port}/a.ts"),
        format!("ws://127.0.0.1:{port}/a.ts"),
        format!("127.0.0.1:{port}/a.ts"),
        format!("//127.0.0.1:{port}/a.ts"),
        format!("http:127.0.0.1:{port}/a.ts"),
        format!("http:///127.0.0.1:{port}/a.ts"),
        format!("https://:{port}/a.ts"),
        "file:///etc/hosts".to_string(),
        "http://".to_string(),
        "not an address".to_string(),
        String::new(),
    ] {
        let (status, body) = get(server.port(), &proxied(&address));
        assert_eq!(status, 400, "{address:?}");
        assert_eq!(body, OriginError::BadAddress.to_string(), "{address:?}");
    }
    assert_eq!(get(server.port(), "/video.m3u8").0, 400);
    assert!(!trap.was_reached());
}

#[test]
fn answers_with_an_error_while_no_transport_is_attached() {
    let guard = Guard {
        allows: |address| address.is_loopback(),
        ..Guard::public_only()
    };
    let relay = Arc::new(Relay::new(SILENCE));
    let server = Server::start(0, Origin::over(relay, guard)).unwrap();
    let trap = Trap::new();
    for scheme in ["https", "http"] {
        let address = format!("{scheme}://127.0.0.1:{}/a.ts", trap.port());
        let expected = (502, OriginError::NotReady.to_string());
        assert_eq!(get(server.port(), &proxied(&address)), expected);
    }
    assert!(!trap.was_reached());
}
