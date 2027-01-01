//! Private origins: refused, except the exact hosts the app names through the C
//! interface, and at every redirect. The server here has the guard of a shipped
//! core, and every name of `.test` stands for the development machine, a private
//! address.

mod common;

use std::io::{self, Write};
use std::net::{IpAddr, Ipv4Addr, TcpListener};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use common::videos::{call, one_at_a_time};
use common::{denylist, read_head, respond, settle, Folder, Player, Upstream};
use rcgen::{
    date_time_ymd, BasicConstraints, CertificateParams, DnType, ExtendedKeyUsagePurpose, IsCa,
    KeyPair, KeyUsagePurpose,
};
use rncv_core::ios::{rncv_core_allow_private_hosts, rncv_core_origin_headers};
use rncv_core::origin::{is_public, Guard, Origin};
use rncv_core::server::{Cache, Server};
use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
use rustls::{ServerConfig, ServerConnection, StreamOwned};
use serde_json::Value;

const REFUSED: (u16, &[u8]) = (403, b"rncv-core: private origin refused");

fn lookup(name: &str) -> io::Result<Vec<IpAddr>> {
    match name.trim_end_matches('.').ends_with(".test") {
        true => Ok(vec![Ipv4Addr::LOCALHOST.into()]),
        false => Err(io::ErrorKind::NotFound.into()),
    }
}

/// A caching server with the lock and no list; both are given back on drop.
struct Session {
    server: Server,
    _folder: Folder,
    _lock: MutexGuard<'static, ()>,
}

impl Session {
    fn new() -> Self {
        Self::over(|guard| Origin::guarded_by(|| true, Duration::from_secs(5), guard))
    }

    fn over(client: impl FnOnce(Guard) -> io::Result<Origin>) -> Self {
        let lock = one_at_a_time();
        let folder = Folder::new();
        let guard = Guard {
            allows: is_public,
            lookup,
        };
        let origin = client(guard).unwrap();
        let cache = Cache {
            folder: folder.0.clone(),
            denylist: denylist(),
        };
        Self {
            server: Server::caching(0, origin, cache).unwrap(),
            _folder: folder,
            _lock: lock,
        }
    }

    fn ask(&self, address: &str) -> (u16, Vec<u8>) {
        Player::get(self.server.port(), address).whole()
    }

    fn assert_refused(&self, address: &str) {
        let (status, body) = self.ask(address);
        assert_eq!((status, &body[..]), REFUSED, "{address}");
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        allow("[]");
        call(rncv_core_origin_headers, "[]");
    }
}

fn allow(hosts: &str) -> Value {
    call(rncv_core_allow_private_hosts, hosts)
}

fn named(origin: &Upstream, host: &str, path: &str) -> String {
    format!("http://{host}:{}{path}", origin.port)
}

#[test]
fn asks_an_allowed_host_on_a_private_address() {
    let session = Session::new();
    let origin = Upstream::serving(200, b"video");
    let address = named(&origin, "private.test", "/a.mp4");
    session.assert_refused(&address);
    assert_eq!(origin.requests(), 0);

    assert_eq!(allow(r#"["private.test", "127.0.0.1"]"#)["code"], 0);
    assert_eq!(session.ask(&address), (200, b"video".to_vec()));
    assert_eq!(session.ask(&origin.url("/b.mp4")), (200, b"video".to_vec()));
    assert_eq!(origin.requests(), 2);

    // Taken off the list, it is refused from the next request.
    assert_eq!(allow("[]")["code"], 0);
    session.assert_refused(&named(&origin, "private.test", "/c.mp4"));
    assert_eq!(origin.requests(), 2);
}

#[test]
fn takes_only_the_exact_host() {
    let session = Session::new();
    let origin = Upstream::serving(200, b"video");
    assert_eq!(allow(r#"["private.test"]"#)["code"], 0);
    for host in [
        "a.private.test",
        "evilprivate.test",
        "private.test.evil.test",
    ] {
        session.assert_refused(&named(&origin, host, "/a.mp4"));
    }
    assert_eq!(origin.requests(), 0);
    for (path, host) in [("/b.mp4", "private.test."), ("/c.mp4", "PRIVATE.TEST")] {
        let answer = session.ask(&named(&origin, host, path));
        assert_eq!(answer, (200, b"video".to_vec()), "{host}");
    }
}

#[test]
fn refuses_an_entry_that_is_more_than_a_host_and_keeps_the_old_list() {
    let session = Session::new();
    let origin = Upstream::serving(200, b"video");
    assert_eq!(allow(r#"["private.test"]"#)["code"], 0);
    for entry in [
        "*.private.test",
        "*",
        "http://other.test",
        "other.test/path",
        "other.test:80",
        "user@other.test",
        "",
    ] {
        let answer = allow(&format!(r#"["other.test", "{entry}"]"#));
        assert_eq!(answer["code"], -7, "{entry}: {answer}");
        assert_eq!(answer["field"], "origin.allowPrivateHosts[1]", "{entry}");
    }
    assert_eq!(allow("other.test")["field"], "origin.allowPrivateHosts");
    assert_eq!(
        session.ask(&named(&origin, "private.test", "/a.mp4")).0,
        200
    );
    session.assert_refused(&named(&origin, "other.test", "/a.mp4"));
}

#[test]
fn refuses_a_redirect_to_a_private_host_at_any_hop() {
    let session = Session::new();
    let private = Upstream::serving(200, b"private");
    let by_name = named(&private, "private.test", "/x.mp4");
    let by_address = private.url("/y.mp4");
    let public = Upstream::new(move |head, stream| {
        let to = match head.split(' ').nth(1) {
            Some("/direct.mp4") => by_name.clone(),
            Some("/first.mp4") => "/second.mp4".to_string(),
            _ => by_address.clone(),
        };
        respond(stream, 302, &format!("Location: {to}\r\n"), b"");
    });
    // The one public origin of this test.
    assert_eq!(allow(r#"["public.test"]"#)["code"], 0);

    session.assert_refused(&named(&public, "public.test", "/direct.mp4"));
    session.assert_refused(&named(&public, "public.test", "/first.mp4"));
    settle();
    assert_eq!(public.paths(), ["/direct.mp4", "/first.mp4", "/second.mp4"]);
    assert_eq!(private.requests(), 0, "{:?}", private.paths());
}

#[test]
fn sends_the_origin_headers_to_no_other_host_after_a_redirect() {
    let session = Session::new();
    let second = Upstream::serving(200, b"moved");
    let to = named(&second, "private.test", "/b.mp4");
    let first = Upstream::new(move |_, stream| {
        respond(stream, 302, &format!("Location: {to}\r\n"), b"");
    });
    assert_eq!(allow(r#"["public.test", "private.test"]"#)["code"], 0);
    let rules = r#"[{"host":"public.test","headers":{"X-Key":"for-public-only"}}]"#;
    assert_eq!(call(rncv_core_origin_headers, rules)["code"], 0);

    let answer = session.ask(&named(&first, "public.test", "/a.mp4"));
    assert_eq!(answer, (200, b"moved".to_vec()));
    assert!(
        first.head(0).contains("for-public-only"),
        "{}",
        first.head(0)
    );
    assert!(
        !second.head(0).contains("for-public-only"),
        "{}",
        second.head(0)
    );
}

/// An `https` origin of `public.test`, under an authority made for the test,
/// that sends every request on to `to`. Gives the authority, the port and the
/// head of each request.
fn https_redirecting(to: String) -> (CertificateDer<'static>, u16, Receiver<String>) {
    let authority_key = KeyPair::generate().unwrap();
    let mut params = CertificateParams::new(Vec::new()).unwrap();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.key_usages = vec![KeyUsagePurpose::KeyCertSign];
    // Not the default name, which the server's certificate has.
    let name = &mut params.distinguished_name;
    name.push(DnType::CommonName, "rncv test authority");
    let authority = params.self_signed(&authority_key).unwrap();

    let key = KeyPair::generate().unwrap();
    let mut params = CertificateParams::new(vec!["public.test".to_string()]).unwrap();
    params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
    // Apple refuses a server certificate that is good for years.
    let now = date_time_ymd(1970, 1, 1) + SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let day = Duration::from_secs(24 * 60 * 60);
    (params.not_before, params.not_after) = (now - day, now + day * 30);
    let leaf = params.signed_by(&key, &authority, &authority_key).unwrap();

    // As the client under test: the other provider needs CMake.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![leaf.der().clone()],
            PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
        )
        .unwrap();
    let config = Arc::new(config);
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen, heads) = channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let connection = ServerConnection::new(Arc::clone(&config)).unwrap();
            let mut stream = StreamOwned::new(connection, stream.unwrap());
            let _ = seen.send(read_head(&mut stream));
            let _ = write!(
                stream,
                "HTTP/1.1 302 X\r\nLocation: {to}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            );
            stream.conn.send_close_notify();
            let _ = stream.flush();
        }
    });
    (authority.der().clone(), port, heads)
}

#[test]
fn sends_no_origin_header_after_a_redirect_from_https_to_http() {
    let plain = Upstream::serving(200, b"moved");
    // The same host, so that the rules name it on both sides of the redirect.
    let (authority, port, secure) = https_redirecting(named(&plain, "public.test", "/b.mp4"));
    let session = Session::over(|guard| Origin::trusting(authority, guard));
    assert_eq!(allow(r#"["public.test"]"#)["code"], 0);
    let rules = r#"[{"host":"public.test","headers":{"X-Key":"for-https-only"}}]"#;
    assert_eq!(call(rncv_core_origin_headers, rules)["code"], 0);

    let answer = session.ask(&format!("https://public.test:{port}/a.mp4"));
    assert_eq!(answer, (200, b"moved".to_vec()));
    let head = secure.try_recv().unwrap();
    assert!(head.contains("for-https-only"), "{head}");
    assert!(
        !plain.head(0).contains("for-https-only"),
        "{}",
        plain.head(0)
    );
}
