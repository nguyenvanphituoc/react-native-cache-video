//! What the origin client refuses without a device: addresses it will not
//! connect to, a platform verifier that was never started, and certificates
//! a revocation step without an answer must not let through.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};

use rncv_core::origin::{OcspOnlyPlatform, Origin, OriginError};
use rncv_core::server::Server;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};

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

/// A platform verifier that answers what it is told to.
#[derive(Debug)]
struct Answering(Result<(), rustls::Error>);

impl ServerCertVerifier for Answering {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        self.0.clone().map(|()| ServerCertVerified::assertion())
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

/// A certificate for `origin.test`, with or without an OCSP responder.
fn certificate(ocsp_responder: bool) -> CertificateDer<'static> {
    let mut openssl = std::process::Command::new("openssl");
    openssl.args([
        "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
    ]);
    openssl.args(["-subj", "/CN=origin.test", "-outform", "DER"]);
    openssl.args(["-keyout", "/dev/null"]);
    openssl.args(["-addext", "subjectAltName=DNS:origin.test"]);
    if ocsp_responder {
        openssl.args(["-addext", "authorityInfoAccess=OCSP;URI:http://ocsp.test"]);
    }
    let output = openssl.output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    CertificateDer::from(output.stdout)
}

#[test]
fn lets_through_only_a_revocation_that_could_not_be_checked() {
    let revoked = rustls::Error::InvalidCertificate(CertificateError::Revoked);
    let verify = |answer: &rustls::Error, leaf: &CertificateDer, name: &str, stapled: &[u8]| {
        OcspOnlyPlatform(Answering(Err(answer.clone()))).verify_server_cert(
            leaf,
            &[],
            &ServerName::try_from(name).unwrap(),
            stapled,
            UnixTime::now(),
        )
    };
    let crl_only = certificate(false);
    assert!(verify(&revoked, &crl_only, "origin.test", &[]).is_ok());
    // the name is still checked
    assert!(matches!(
        verify(&revoked, &crl_only, "other.test", &[]),
        Err(rustls::Error::InvalidCertificate(_))
    ));
    // a stapled answer, or a responder to ask: revoked means revoked
    assert_eq!(
        verify(&revoked, &crl_only, "origin.test", &[1]).unwrap_err(),
        revoked
    );
    assert_eq!(
        verify(&revoked, &certificate(true), "origin.test", &[]).unwrap_err(),
        revoked
    );
    // and every other refusal stands
    for other in [CertificateError::UnknownIssuer, CertificateError::Expired] {
        let other = rustls::Error::InvalidCertificate(other);
        assert_eq!(
            verify(&other, &crl_only, "origin.test", &[]).unwrap_err(),
            other
        );
    }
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
fn answers_with_an_error_while_the_verifier_is_not_ready() {
    let server = Server::start(0, Origin::with_readiness(|| false).unwrap()).unwrap();
    let trap = Trap::new();
    for scheme in ["https", "http"] {
        let address = format!("{scheme}://127.0.0.1:{}/a.ts", trap.port());
        let expected = (502, OriginError::VerifierNotReady.to_string());
        assert_eq!(get(server.port(), &proxied(&address)), expected);
    }
    assert!(!trap.was_reached());
}
