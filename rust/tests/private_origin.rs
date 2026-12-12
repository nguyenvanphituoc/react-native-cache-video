//! Which origins the core connects to: public addresses only. The servers here
//! use the rule of a shipped core, not the allowance of the other tests.

mod common;

use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpListener};
use std::time::Duration;

use common::{denylist, proxied, respond, settle, Folder, Player, Upstream};
use rncv_core::origin::{is_public, Guard, Origin};
use rncv_core::server::{Cache, Server};

const REFUSED: (u16, &[u8]) = (403, b"rncv-core: private origin refused");

fn server(folder: &Folder, guard: Guard) -> Server {
    let origin = Origin::guarded_by(|| true, Duration::from_secs(5), guard).unwrap();
    let cache = Cache {
        folder: folder.0.clone(),
        denylist: denylist(),
    };
    Server::caching(0, origin, cache).unwrap()
}

fn ask(server: &Server, address: &str) -> (u16, Vec<u8>) {
    Player::ask(server.port(), "GET", &proxied(address), "").whole()
}

fn assert_refused(server: &Server, address: &str) {
    let (status, body) = ask(server, address);
    assert_eq!((status, &body[..]), REFUSED, "{address}");
}

/// Names that stand for an address, as the tests of lookups need them.
fn lookup(name: &str) -> io::Result<Vec<IpAddr>> {
    match name {
        "private.test" => Ok(vec![Ipv4Addr::new(10, 0, 0, 1).into()]),
        "public.test" => Ok(vec![Ipv4Addr::LOCALHOST.into()]),
        _ => Err(io::ErrorKind::NotFound.into()),
    }
}

/// A listener that nothing should reach.
struct Trap(TcpListener);

impl Trap {
    fn on(address: IpAddr) -> Self {
        let listener = TcpListener::bind((address, 0)).unwrap();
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

fn v4(text: &str) -> IpAddr {
    text.parse::<Ipv4Addr>().unwrap().into()
}

#[test]
fn public_addresses_are_fetched() {
    let folder = Folder::new();
    let server = server(&folder, Guard::public_only());
    // Whether these answer depends on the network: what must not happen is a
    // refusal of the core.
    std::thread::scope(|scope| {
        for host in ["93.184.216.34", "8.8.8.8", "[2606:4700::1111]"] {
            let port = server.port();
            scope.spawn(move || {
                let address = format!("https://{host}/seg.ts");
                let mut player = Player::ask(port, "GET", &proxied(&address), "");
                // an unanswered connection takes the whole connect time
                std::thread::sleep(Duration::from_secs(11));
                let status = player.status();
                assert_ne!(status, 403, "{address}");
                assert_ne!(player.finish().0, REFUSED.1, "{address}");
            });
        }
    });
}

#[test]
fn the_edges_of_the_private_blocks() {
    let inside = [
        "10.0.0.0",
        "10.255.255.255",
        "172.16.0.0",
        "172.31.255.255",
        "192.168.0.0",
        "192.168.255.255",
        "127.0.0.1",
        "169.254.0.1",
        "100.64.0.0",
        "100.127.255.255",
        "0.0.0.0",
    ];
    let outside = [
        "9.255.255.255",
        "11.0.0.0",
        "172.15.255.255",
        "172.32.0.0",
        "100.63.255.255",
        "100.128.0.0",
    ];
    let folder = Folder::new();
    let server = server(&folder, Guard::public_only());
    for address in inside {
        assert!(!is_public(v4(address)), "{address}");
        assert_refused(&server, &format!("http://{address}/seg.ts"));
        assert_refused(&server, &format!("http://{address}/video.m3u8"));
    }
    for address in outside {
        assert!(is_public(v4(address)), "{address}");
    }
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn every_way_of_writing_a_private_origin_is_refused_without_connecting() {
    let folder = Folder::new();
    let server = server(
        &folder,
        Guard {
            lookup,
            ..Guard::public_only()
        },
    );
    let here = Trap::on(Ipv4Addr::LOCALHOST.into());
    let here6 = Trap::on(Ipv6Addr::LOCALHOST.into());
    let (port, port6) = (here.port(), here6.port());
    for host in [
        format!("localhost:{port}"),
        format!("LOCALHOST.:{port}"),
        format!("foo.localhost:{port}"),
        format!("[::1]:{port6}"),
        format!("[::]:{port6}"),
        "[fc00::1]".to_string(),
        "[fe80::1]".to_string(),
        format!("[::ffff:127.0.0.1]:{port}"),
        // a NAT64 form of 10.0.0.1
        "[64:ff9b::a00:1]".to_string(),
        format!("2130706433:{port}"),
        format!("0x7f.1:{port}"),
        "private.test".to_string(),
    ] {
        for file in ["seg.ts", "video.m3u8"] {
            assert_refused(&server, &format!("http://{host}/{file}"));
        }
        // a part, an open range and a HEAD are asked of the origin another way
        let address = format!("http://{host}/seg.ts");
        for (method, headers) in [("GET", "Range: bytes=0-\r\n"), ("HEAD", "")] {
            let mut player = Player::ask(server.port(), method, &proxied(&address), headers);
            assert_eq!(player.status(), 403, "{method} {address}");
        }
    }
    settle();
    assert!(!here.was_reached());
    assert!(!here6.was_reached());
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn a_redirect_to_a_private_address_is_refused() {
    let trap = Trap::on(Ipv6Addr::LOCALHOST.into());
    let port = trap.port();
    let targets = [
        format!("http://[::1]:{port}/seg.ts"),
        "http://10.0.0.1/seg.ts".to_string(),
        "http://private.test/seg.ts".to_string(),
    ];
    let origin = {
        let targets = targets.clone();
        Upstream::new(move |head, stream| {
            let which: usize = head
                .split(['/', '.'])
                .nth(1)
                .and_then(|n| n.parse().ok())
                .unwrap();
            let location = format!("Location: {}\r\n", targets[which]);
            respond(stream, 302, &location, b"");
        })
    };
    // The origin's own address counts as public here; every other private one
    // stays private.
    let guard = Guard {
        allows: |a| a == IpAddr::from(Ipv4Addr::LOCALHOST) || is_public(a),
        lookup,
    };
    let folder = Folder::new();
    let server = server(&folder, guard);
    for which in 0..targets.len() {
        for extension in ["ts", "m3u8"] {
            let address = format!("http://public.test:{}/{which}.{extension}", origin.port);
            assert_refused(&server, &address);
        }
    }
    assert_eq!(origin.requests(), targets.len() * 2);
    assert!(!trap.was_reached());
    assert_eq!(folder.names(), Vec::<String>::new());
}

#[test]
fn a_name_that_does_not_resolve_is_unreachable() {
    let folder = Folder::new();
    for guard in [
        Guard {
            lookup,
            ..Guard::public_only()
        },
        Guard::public_only(),
    ] {
        let server = server(&folder, guard);
        let (status, body) = ask(&server, "http://nowhere.invalid/seg.ts");
        assert_eq!(
            (status, &body[..]),
            (502, &b"rncv-core: origin unreachable"[..])
        );
    }
}
