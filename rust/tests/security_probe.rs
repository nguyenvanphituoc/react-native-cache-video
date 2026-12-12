//! A security test of the running core, written by someone who did not write it.
//! Each test is a probe: it states what an outsider sends and what must (or, for
//! a recorded finding, does) happen. docs/baseline/rust-security-test.md has the
//! table of probes and findings.
//!
//! The tests run with the `local-origins` allowance (the origin is on this
//! machine), except where a probe builds its own guard.

mod common;

use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, TcpListener, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

use common::{denylist, proxied, respond, settle, Folder, Player, Upstream};
use rcgen::{
    BasicConstraints, Certificate, CertificateParams, CrlDistributionPoint,
    ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose, SerialNumber,
};
use rncv_core::origin::{is_public, Guard, OcspOnlyPlatform, Origin};
use rncv_core::server::{Cache, Server};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};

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

// --- the revocation list address ---------------------------------------------------

#[derive(Debug)]
struct Answering(rustls::Error);

impl ServerCertVerifier for Answering {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        Err(self.0.clone())
    }
    fn verify_tls12_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        unreachable!()
    }
    fn verify_tls13_signature(
        &self,
        _: &[u8],
        _: &CertificateDer<'_>,
        _: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        unreachable!()
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        Vec::new()
    }
}

/// A certificate for `origin.test`, issued by a throwaway authority, naming
/// `list` as its revocation list and no OCSP responder.
fn certificate_naming(list: &str) -> (CertificateDer<'static>, Vec<CertificateDer<'static>>) {
    let key = KeyPair::generate().unwrap();
    let mut params = CertificateParams::new(Vec::new()).unwrap();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
    let authority: Certificate = params.self_signed(&key).unwrap();
    let mut params = CertificateParams::new(vec!["origin.test".to_string()]).unwrap();
    params.serial_number = Some(SerialNumber::from(7));
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    params.use_authority_key_identifier_extension = true;
    params.crl_distribution_points = vec![CrlDistributionPoint {
        uris: vec![list.to_string()],
    }];
    let leaf_key = KeyPair::generate().unwrap();
    let leaf = params.signed_by(&leaf_key, &authority, &key).unwrap();
    (leaf.der().clone(), vec![authority.der().clone()])
}

/// FINDING F1. The address of a revocation list is read from the origin's own
/// certificate and fetched with a plain socket, with none of the private-address
/// rule that every other connection of the core has. A certificate the platform
/// reports as revoked-without-an-OCSP-responder (Android only) makes the core
/// connect to a loopback or local-network address of the certificate's choosing
/// and send `GET <path>` to it. This test records what happens today: it passes
/// while the address IS reached. When the finding is fixed it must be turned
/// around to assert the address is not reached.
#[test]
fn the_revocation_list_address_is_connected_to_even_when_it_is_private() {
    for host in ["127.0.0.1"] {
        let trap = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = trap.local_addr().unwrap().port();
        let seen = std::thread::spawn(move || {
            trap.set_nonblocking(false).unwrap();
            let (mut stream, _) = trap.accept().unwrap();
            let mut head = [0u8; 512];
            let read = stream.read(&mut head).unwrap_or(0);
            String::from_utf8_lossy(&head[..read]).into_owned()
        });
        let (leaf, chain) = certificate_naming(&format!("http://{host}:{port}/internal/admin?x=1"));
        let verifier = OcspOnlyPlatform::new(Answering(rustls::Error::InvalidCertificate(
            CertificateError::Revoked,
        )));
        let answer = verifier.verify_server_cert(
            &leaf,
            &chain,
            &ServerName::try_from("origin.test").unwrap(),
            &[],
            UnixTime::now(),
        );
        // no usable list came back, so the certificate is refused
        assert!(answer.is_err());
        let head = seen.join().unwrap();
        assert!(
            head.starts_with("GET /internal/admin?x=1 HTTP/1.0"),
            "{host}: the private list address was not reached: {head:?}"
        );
    }
}

/// The list fetch is bounded: a list server that never answers is given up on.
#[test]
fn a_silent_revocation_list_server_is_given_up_on_within_the_timeout() {
    let trap = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = trap.local_addr().unwrap().port();
    let _hold = std::thread::spawn(move || {
        let held = trap.accept().map(|(stream, _)| stream);
        std::thread::sleep(Duration::from_secs(8));
        drop(held);
    });
    let (leaf, chain) = certificate_naming(&format!("http://127.0.0.1:{port}/list.crl"));
    let verifier = OcspOnlyPlatform::new(Answering(rustls::Error::InvalidCertificate(
        CertificateError::Revoked,
    )));
    let start = Instant::now();
    let answer = verifier.verify_server_cert(
        &leaf,
        &chain,
        &ServerName::try_from("origin.test").unwrap(),
        &[],
        UnixTime::now(),
    );
    assert!(answer.is_err());
    assert!(
        start.elapsed() < Duration::from_secs(7),
        "{:?}",
        start.elapsed()
    );
}
