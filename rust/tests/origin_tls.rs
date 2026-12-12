//! What the origin client refuses without a device: addresses it will not
//! connect to, a platform verifier that was never started, and certificates
//! whose revocation the platform could not check.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use rcgen::{
    date_time_ymd, BasicConstraints, Certificate, CertificateParams,
    CertificateRevocationListParams, CrlDistributionPoint, CustomExtension,
    ExtendedKeyUsagePurpose, IsCa, KeyIdMethod, KeyPair, KeyUsagePurpose, RevokedCertParams,
    SerialNumber,
};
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

/// A certificate authority made for one test.
struct Authority {
    certificate: Certificate,
    key: KeyPair,
}

impl Authority {
    fn new() -> Self {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(Vec::new()).unwrap();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        params.key_usages = vec![KeyUsagePurpose::KeyCertSign, KeyUsagePurpose::CrlSign];
        let certificate = params.self_signed(&key).unwrap();
        Self { certificate, key }
    }

    fn chain(&self) -> Vec<CertificateDer<'static>> {
        vec![self.certificate.der().clone()]
    }

    /// A certificate for `origin.test` with serial number 7.
    fn leaf(&self, list: Option<&str>, ocsp_responder: bool) -> CertificateDer<'static> {
        let mut params = CertificateParams::new(vec!["origin.test".to_string()]).unwrap();
        params.serial_number = Some(SerialNumber::from(7));
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        params.use_authority_key_identifier_extension = true;
        if let Some(list) = list {
            params.crl_distribution_points = vec![CrlDistributionPoint {
                uris: vec![list.to_string()],
            }];
        }
        if ocsp_responder {
            // authorityInfoAccess: OCSP at http://o
            let mut access = vec![0x30, 0x16, 0x30, 0x14, 0x06, 0x08];
            access.extend([0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x30, 0x01, 0x86, 0x08]);
            access.extend(b"http://o");
            let oid = [1, 3, 6, 1, 5, 5, 7, 1, 1];
            let extension = CustomExtension::from_oid_content(&oid, access);
            params.custom_extensions = vec![extension];
        }
        let key = KeyPair::generate().unwrap();
        let certificate = params
            .signed_by(&key, &self.certificate, &self.key)
            .unwrap();
        certificate.der().clone()
    }

    /// Its revocation list, good until the start of `until`.
    fn list(&self, revoked: &[u64], until: i32) -> Vec<u8> {
        let revoked_certs = revoked
            .iter()
            .map(|&serial| RevokedCertParams {
                serial_number: SerialNumber::from(serial),
                revocation_time: date_time_ymd(2020, 1, 2),
                reason_code: None,
                invalidity_date: None,
            })
            .collect();
        let params = CertificateRevocationListParams {
            this_update: date_time_ymd(2020, 1, 1),
            next_update: date_time_ymd(until, 1, 1),
            crl_number: SerialNumber::from(1),
            issuing_distribution_point: None,
            revoked_certs,
            key_identifier_method: KeyIdMethod::Sha256,
        };
        let list = params.signed_by(&self.certificate, &self.key).unwrap();
        list.der().to_vec()
    }
}

/// A server of one revocation list: its address, and how often it was asked.
fn list_server(list: Vec<u8>) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let address = format!("http://{}/list.crl", listener.local_addr().unwrap());
    let asked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&asked);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            // the whole head: closing with some of it unread resets the answer
            let mut head = Vec::new();
            let mut byte = [0u8];
            while !head.ends_with(b"\r\n\r\n") {
                stream.read_exact(&mut byte).unwrap();
                head.push(byte[0]);
            }
            count.fetch_add(1, Ordering::SeqCst);
            write!(
                stream,
                "HTTP/1.0 200 OK\r\nContent-Length: {}\r\n\r\n",
                list.len()
            )
            .unwrap();
            stream.write_all(&list).unwrap();
        }
    });
    (address, asked)
}

fn revoked() -> rustls::Error {
    rustls::Error::InvalidCertificate(CertificateError::Revoked)
}

/// What the wrapper says when the platform answers `answer`.
fn verify(
    answer: rustls::Error,
    leaf: &CertificateDer,
    chain: &[CertificateDer],
    name: &str,
    stapled: &[u8],
) -> Result<ServerCertVerified, rustls::Error> {
    OcspOnlyPlatform::new(Answering(Err(answer))).verify_server_cert(
        leaf,
        chain,
        &ServerName::try_from(name).unwrap(),
        stapled,
        UnixTime::now(),
    )
}

#[test]
fn accepts_a_certificate_that_its_revocation_list_does_not_name() {
    let authority = Authority::new();
    let (address, asked) = list_server(authority.list(&[8], 2099));
    let leaf = authority.leaf(Some(&address), false);
    let platform = OcspOnlyPlatform::new(Answering(Err(revoked())));
    let name = ServerName::try_from("origin.test").unwrap();
    for _ in 0..2 {
        platform
            .verify_server_cert(&leaf, &authority.chain(), &name, &[], UnixTime::now())
            .unwrap();
    }
    // the list is kept for the next connection
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

#[test]
fn refuses_a_certificate_that_its_revocation_list_names() {
    let authority = Authority::new();
    let (address, asked) = list_server(authority.list(&[7], 2099));
    let leaf = authority.leaf(Some(&address), false);
    let answer = verify(revoked(), &leaf, &authority.chain(), "origin.test", &[]);
    assert_eq!(answer.unwrap_err(), revoked());
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

#[test]
fn refuses_when_no_trustworthy_revocation_list_can_be_had() {
    let authority = Authority::new();
    let (forged, _) = list_server(Authority::new().list(&[], 2099));
    let (outdated, _) = list_server(authority.list(&[], 2021));
    let (garbage, _) = list_server(b"not a list".to_vec());
    // taken and closed again, so nothing listens
    let silent = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let nobody = format!("http://{}/list.crl", silent.local_addr().unwrap());
    drop(silent);
    for list in [
        Some(forged.as_str()),
        Some(&outdated),
        Some(&garbage),
        Some(&nobody),
        Some("ldap://origin.test/list"),
        None,
    ] {
        let leaf = authority.leaf(list, false);
        let answer = verify(revoked(), &leaf, &authority.chain(), "origin.test", &[]);
        assert_eq!(answer.unwrap_err(), revoked(), "{list:?}");
    }
}

#[test]
fn asks_for_a_list_only_where_the_platform_could_not_check() {
    let authority = Authority::new();
    let (address, asked) = list_server(authority.list(&[], 2099));
    let leaf = authority.leaf(Some(&address), false);
    let chain = authority.chain();
    // the name is still checked
    assert!(matches!(
        verify(revoked(), &leaf, &chain, "other.test", &[]),
        Err(rustls::Error::InvalidCertificate(_))
    ));
    // without its issuer the list cannot be checked
    assert_eq!(
        verify(revoked(), &leaf, &[], "origin.test", &[]).unwrap_err(),
        revoked()
    );
    // a stapled answer, or a responder to ask: revoked means revoked
    assert_eq!(
        verify(revoked(), &leaf, &chain, "origin.test", &[1]).unwrap_err(),
        revoked()
    );
    let with_responder = authority.leaf(Some(&address), true);
    assert_eq!(
        verify(revoked(), &with_responder, &chain, "origin.test", &[]).unwrap_err(),
        revoked()
    );
    // and every other refusal stands
    for other in [CertificateError::UnknownIssuer, CertificateError::Expired] {
        let other = rustls::Error::InvalidCertificate(other);
        assert_eq!(
            verify(other.clone(), &leaf, &chain, "origin.test", &[]).unwrap_err(),
            other
        );
    }
    assert_eq!(asked.load(Ordering::SeqCst), 0);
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
