//! A security test of the running core, written by someone who did not write it.
//! Each test is a probe: it states what an outsider sends and what must (or, for
//! a recorded finding, does) happen. docs/baseline/rust-security-test.md has the
//! table of probes and findings.
//!
//! The tests run with the `local-origins` allowance (the origin is on this
//! machine), except where a probe builds its own guard. This file holds the
//! secret and the private origins.

mod common;

use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};
use std::time::Duration;

use common::{denylist, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::origin::{is_public, Guard, Origin};
use rncv_core::server::{Cache, Server};

const SECRET_REFUSED: &[u8] = b"rncv-core: secret refused";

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

// --- the secret -----------------------------------------------------------------

#[test]
fn a_guarded_server_answers_only_the_exact_secret_and_touches_nothing_otherwise() {
    let origin = bytes_origin();
    let folder = Folder::new();
    let server = guarded(&folder);
    let port = server.port();
    let secret = server.secret().unwrap().to_string();
    let target = proxied(&origin.url("/seg.ts"));
    let wrong = format!(
        "{}{}",
        &secret[..31],
        if secret.ends_with('0') { '1' } else { '0' }
    );
    let upper = secret.to_uppercase();

    let refused = [
        ("no secret", target.clone()),
        ("empty", format!("{target}&__rncv_secret=")),
        (
            "wrong in the last digit",
            format!("{target}&__rncv_secret={wrong}"),
        ),
        (
            "a prefix",
            format!("{target}&__rncv_secret={}", &secret[..16]),
        ),
        (
            "one character more",
            format!("{target}&__rncv_secret={secret}0"),
        ),
        (
            "the name in another case",
            format!("{target}&__RNCV_SECRET={secret}"),
        ),
        ("another name", format!("{target}&secret={secret}")),
        (
            "twice, right then wrong",
            format!("{target}&__rncv_secret={secret}&__rncv_secret={wrong}"),
        ),
        (
            "twice, wrong then right",
            format!("{target}&__rncv_secret={wrong}&__rncv_secret={secret}"),
        ),
        (
            "twice, both right",
            format!("{target}&__rncv_secret={secret}&__rncv_secret={secret}"),
        ),
        ("in the path", format!("/{secret}{target}")),
        (
            "in the fragment",
            format!("{target}#__rncv_secret={secret}"),
        ),
        (
            "padded with a space",
            format!("{target}&__rncv_secret=%20{secret}"),
        ),
        (
            "with a null byte",
            format!("{target}&__rncv_secret={secret}%00"),
        ),
    ];
    for (what, target) in &refused {
        // a fragment is cut by hyper's parser or refused as a bad request; either way no 200
        let (status, body) = ask(port, "GET", target, "");
        assert_ne!(status, 200, "{what}");
        if status == 403 {
            assert_eq!(body, SECRET_REFUSED, "{what}");
        }
    }
    // an upper-case copy of a lower-case hex secret is a different secret
    if upper != secret {
        let (status, _) = ask(port, "GET", &format!("{target}&__rncv_secret={upper}"), "");
        assert_eq!(status, 403, "upper case");
    }
    // in a header, not the address
    let (status, _) = ask(port, "GET", &target, &format!("X-Rncv-Secret: {secret}\r\nCookie: __rncv_secret={secret}\r\nAuthorization: Bearer {secret}\r\n"));
    assert_eq!(status, 403, "the secret in a header");
    // other methods are refused for the secret first, not for the method
    for method in [
        "POST", "PUT", "DELETE", "HEAD", "OPTIONS", "TRACE", "CONNECT",
    ] {
        let (status, _) = ask(port, method, &target, "");
        assert_eq!(status, 403, "{method} without the secret");
    }
    settle();
    assert_eq!(
        origin.requests(),
        0,
        "the origin was reached without the secret"
    );
    assert_eq!(folder.names(), Vec::<String>::new());

    // The exact secret is answered; a percent-encoded name is the same name.
    for name in ["__rncv_secret", "__rncv%5Fsecret"] {
        let (status, body) = ask(port, "GET", &format!("{target}&{name}={secret}"), "");
        assert_eq!((status, &body[..]), (200, &b"bytes"[..]), "{name}");
    }
    // The secret is the player's: it does not go on to the origin.
    for index in 0..origin.requests() {
        assert!(
            !origin.head(index).contains(&secret),
            "{}",
            origin.head(index)
        );
    }
}

#[test]
fn a_refusal_names_neither_the_secret_nor_the_origin() {
    let folder = Folder::new();
    let server = guarded(&folder);
    let secret = server.secret().unwrap().to_string();
    let address = "http://10.1.2.3/seg.ts?token=abc";
    let mut seen = Vec::new();
    for target in [
        proxied(address),
        format!("{}&__rncv_secret={}", proxied(address), &secret[..8]),
    ] {
        let mut player = Player::ask(server.port(), "GET", &target, "");
        player.status();
        let head = player.head.clone();
        let (body, _) = player.finish();
        seen.push(format!("{head}{}", String::from_utf8_lossy(&body)));
    }
    for text in seen {
        assert!(!text.contains(&secret[..8]), "{text}");
        assert!(
            !text.contains("10.1.2.3") && !text.contains("abc"),
            "{text}"
        );
    }
}

#[test]
fn the_secret_is_not_the_same_twice() {
    let folder = Folder::new();
    let one = guarded(&folder);
    let two = guarded(&folder);
    assert_ne!(one.secret(), two.secret());
    let secrets: Vec<String> = (0..50)
        .map(|_| {
            let server = guarded(&folder);
            server.secret().unwrap().to_string()
        })
        .collect();
    let mut unique = secrets.clone();
    unique.sort();
    unique.dedup();
    assert_eq!(unique.len(), secrets.len(), "a secret came twice");
    assert!(secrets
        .iter()
        .all(|s| s.len() == 32 && s != &"0".repeat(32)));
}

// --- private origins -------------------------------------------------------------

/// A server with the rule of the shipped core: public addresses only.
fn shipped_rule(folder: &Folder) -> Server {
    let origin = Origin::guarded_by(|| true, Duration::from_secs(5), Guard::public_only()).unwrap();
    caching(folder, origin)
}

#[test]
fn private_origins_written_in_unusual_ways_are_refused_and_nothing_is_connected() {
    struct Trap(TcpListener);
    impl Trap {
        fn on(address: std::net::IpAddr) -> Self {
            let listener = TcpListener::bind((address, 0)).unwrap();
            listener.set_nonblocking(true).unwrap();
            Self(listener)
        }
        fn port(&self) -> u16 {
            self.0.local_addr().unwrap().port()
        }
    }
    let folder = Folder::new();
    let server = shipped_rule(&folder);
    let v4 = Trap::on(Ipv4Addr::LOCALHOST.into());
    let v6 = Trap::on(Ipv6Addr::LOCALHOST.into());
    let (p4, p6) = (v4.port(), v6.port());
    let hosts = [
        format!("user@127.0.0.1:{p4}"),
        format!("example.com@127.0.0.1:{p4}"),
        format!("example.com%40127.0.0.1:{p4}"),
        format!("127.1:{p4}"),
        format!("017700000001:{p4}"),
        format!("0x7f000001:{p4}"),
        format!("127.0.0.1.:{p4}"),
        format!("0:{p4}"),
        format!("[::ffff:7f00:1]:{p6}"),
        format!("[0:0:0:0:0:0:0:1]:{p6}"),
        format!("[::1%25lo0]:{p6}"),
        format!("localhost.localdomain:{p4}"),
        format!("127.0.0.1\\@example.com:{p4}"),
        "169.254.169.254".to_string(),
        "[fd00:ec2::254]".to_string(),
        "192.168.1.1".to_string(),
        "100.100.100.200".to_string(),
        "metadata.google.internal.localhost".to_string(),
    ];
    for host in &hosts {
        let address = format!("http://{host}/seg.ts");
        let (status, body) = ask(server.port(), "GET", &proxied(&address), "");
        // refused as private or as a bad address, or (a name that does not
        // resolve) as unreachable: never served, and never a connection
        assert!(
            status != 200 && !body.starts_with(b"bytes"),
            "{address} answered {status}"
        );
    }
    settle();
    for trap in [&v4, &v6] {
        assert!(
            trap.0.accept().is_err(),
            "a private address was connected to"
        );
    }
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn the_private_rule_has_no_gap_in_the_six_to_four_and_nat64_forms() {
    for (text, public) in [
        ("2002:7f00:1::1", false),
        ("2002:0a00:0001::", false),
        ("2002:5db8:d822::", true),
        ("64:ff9b::7f00:1", false),
        ("64:ff9b::808:808", true),
        ("64:ff9b:1::1", false),
        ("::ffff:10.0.0.1", false),
        ("::ffff:8.8.8.8", true),
        ("::127.0.0.1", false),
        ("::", false),
        ("fec0::1", false),
        ("ff02::1", false),
        ("224.0.0.1", false),
        ("255.255.255.255", false),
        ("192.0.0.1", true),
        ("198.18.0.1", true),
        ("192.0.2.1", true),
    ] {
        let address: std::net::IpAddr = text.parse().unwrap();
        assert_eq!(is_public(address), public, "{text}");
    }
}
