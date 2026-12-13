//! Security probes of the running core: the address of a certificate revocation
//! list. See security_probe.rs and docs/baseline/rust-security-test.md.

mod common;

use std::io::Read;
use std::net::{Ipv4Addr, TcpListener};
use std::time::{Duration, Instant};

use rcgen::{
    BasicConstraints, Certificate, CertificateParams, CrlDistributionPoint,
    ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose, SerialNumber,
};
use rncv_core::origin::OcspOnlyPlatform;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};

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
