//! Revocation of a certificate that names only a revocation list, for a
//! platform verifier that cannot read one.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use reqwest::Url;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::WebPkiSupportedAlgorithms;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};
use tokio::runtime::{Handle, RuntimeFlavor};
use webpki::{
    anchor_from_trusted_cert, CertRevocationList, EndEntityCert, ExpirationPolicy, KeyUsage,
    OwnedCertRevocationList, RevocationCheckDepth, RevocationOptionsBuilder, UnknownStatusPolicy,
};

/// Longest wait for one list, from connecting to its last byte.
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a list is used before it is asked for again.
const KEPT_FOR: Duration = Duration::from_secs(60 * 60);
const LIST_LIMIT: u64 = 16 * 1024 * 1024;

/// Lists that could be checked, by address, with the time each was fetched.
type Kept = Mutex<HashMap<String, (Instant, Arc<Vec<u8>>)>>;

/// For a platform verifier whose revocation step speaks only OCSP, as Android's
/// does: it reports a certificate that names no OCSP responder (CRL only, as
/// many public authorities now issue them) as revoked, whatever its state.
///
/// Only for that case (reported revoked, nothing stapled, no responder named)
/// is the certificate's revocation list fetched. It is accepted when a list
/// signed by its issuer, and not out of date, does not name it. No list means
/// refused. Android reports the case after it has accepted the chain, the dates
/// and the key usage; the host name, which the platform verifier checks only
/// after a clean answer, is checked here. Every other answer stands.
#[derive(Debug)]
pub struct OcspOnlyPlatform<V> {
    platform: V,
    algorithms: WebPkiSupportedAlgorithms,
    kept: Kept,
}

impl<V> OcspOnlyPlatform<V> {
    pub fn new(platform: V) -> Self {
        // As in `origin`: the other provider is far larger.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        Self {
            platform,
            algorithms: provider.signature_verification_algorithms,
            kept: Mutex::default(),
        }
    }

    /// Whether a list of its issuer vouches for the certificate.
    fn not_revoked(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        now: UnixTime,
    ) -> bool {
        // No issuer to check a list with, so none is asked for.
        if intermediates.is_empty() {
            return false;
        }
        for address in list_addresses(end_entity).into_iter().take(3) {
            let kept = self
                .kept
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&address)
                .filter(|(since, _)| since.elapsed() < KEPT_FOR)
                .cloned();
            let Some((since, list)) = kept.or_else(|| {
                let list = off_the_runtime(|| fetch(&address)).ok()?;
                Some((Instant::now(), Arc::new(list)))
            }) else {
                continue;
            };
            let verdict = self.check(end_entity, intermediates, &list, now);
            if matches!(verdict, Ok(()) | Err(webpki::Error::CertRevoked)) {
                self.kept
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(address, (since, list));
                return verdict.is_ok();
            }
        }
        false
    }

    /// `Ok` when `list` is current, signed by the issuer among `intermediates`,
    /// and silent about the certificate.
    fn check(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        list: &[u8],
        now: UnixTime,
    ) -> Result<(), webpki::Error> {
        let certificate = EndEntityCert::try_from(end_entity)?;
        let list = CertRevocationList::from(OwnedCertRevocationList::from_der(list)?);
        let lists = [&list];
        let mut verdict = Err(webpki::Error::UnknownIssuer);
        for issuer in intermediates {
            let Ok(anchor) = anchor_from_trusted_cert(issuer) else {
                continue;
            };
            let Ok(options) = RevocationOptionsBuilder::new(&lists) else {
                break;
            };
            let options = options
                .with_depth(RevocationCheckDepth::EndEntity)
                .with_status_policy(UnknownStatusPolicy::Deny)
                .with_expiration_policy(ExpirationPolicy::Enforce)
                .build();
            // The issuer stands in as the root: the platform has already
            // judged the chain above it.
            verdict = certificate
                .verify_for_usage(
                    self.algorithms.all,
                    &[anchor],
                    &[],
                    now,
                    KeyUsage::server_auth(),
                    Some(options),
                    None,
                )
                .map(|_| ());
            if !matches!(verdict, Err(webpki::Error::UnknownIssuer)) {
                break;
            }
        }
        verdict
    }
}

impl<V: ServerCertVerifier> ServerCertVerifier for OcspOnlyPlatform<V> {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let answer = self.platform.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        );
        match answer {
            Err(rustls::Error::InvalidCertificate(CertificateError::Revoked))
                if ocsp_response.is_empty() && !names_ocsp_responder(end_entity) =>
            {
                let certificate = ParsedCertificate::try_from(end_entity)?;
                rustls::client::verify_server_name(&certificate, server_name)?;
                if self.not_revoked(end_entity, intermediates, now) {
                    Ok(ServerCertVerified::assertion())
                } else {
                    Err(CertificateError::Revoked.into())
                }
            }
            answer => answer,
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.platform.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.platform.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.platform.supported_verify_schemes()
    }
}

/// Whether the certificate holds the object identifier of an OCSP access
/// method, 1.3.6.1.5.5.7.48.1. DER has one way to write it.
fn names_ocsp_responder(certificate: &[u8]) -> bool {
    const OCSP: [u8; 10] = [0x06, 0x08, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x30, 0x01];
    certificate.windows(OCSP.len()).any(|window| window == OCSP)
}

/// The `http` addresses in the certificate's CRL distribution points,
/// extension 2.5.29.31.
fn list_addresses(certificate: &[u8]) -> Vec<String> {
    const POINTS: [u8; 5] = [0x06, 0x03, 0x55, 0x1d, 0x1f];
    let mut found = Vec::new();
    let Some(at) = certificate.windows(POINTS.len()).position(|w| w == POINTS) else {
        return found;
    };
    let mut value = element(&certificate[at + POINTS.len()..]);
    // the optional "critical" flag
    if let Some((0x01, _, rest)) = value {
        value = element(rest);
    }
    if let Some((0x04, points, _)) = value {
        addresses_within(points, &mut found);
    }
    found
}

fn addresses_within(mut der: &[u8], found: &mut Vec<String>) {
    while let Some((tag, value, rest)) = element(der) {
        // 0x86 is a general name holding an address
        if tag == 0x86 {
            if let Ok(address) = std::str::from_utf8(value) {
                if address.starts_with("http://") {
                    found.push(address.to_string());
                }
            }
        } else if tag & 0x20 != 0 {
            addresses_within(value, found);
        }
        der = rest;
    }
}

/// The tag and content of the first DER element, and what follows it.
fn element(der: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = der.split_first()?;
    let (&first, mut rest) = rest.split_first()?;
    let mut length = usize::from(first);
    if first >= 0x80 {
        let count = usize::from(first & 0x7f);
        if !(1..=3).contains(&count) || rest.len() < count {
            return None;
        }
        let (bytes, after) = rest.split_at(count);
        length = bytes.iter().fold(0, |sum, &b| sum << 8 | usize::from(b));
        rest = after;
    }
    (rest.len() >= length).then(|| (tag, &rest[..length], &rest[length..]))
}

/// Lets the other connections go on while this thread waits.
fn off_the_runtime<T>(work: impl FnOnce() -> T) -> T {
    match Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(work)
        }
        _ => work(),
    }
}

/// The body of a `200` answer to a plain `GET`. Plain is what these addresses
/// are: the list is signed, and asking over TLS would need a list itself.
fn fetch(address: &str) -> io::Result<Vec<u8>> {
    let deadline = Instant::now() + FETCH_TIMEOUT;
    let left = || {
        let left = deadline.saturating_duration_since(Instant::now());
        (!left.is_zero())
            .then_some(left)
            .ok_or_else(|| io::Error::from(io::ErrorKind::TimedOut))
    };
    let url = Url::parse(address).map_err(io::Error::other)?;
    let host = url.host_str().ok_or(io::ErrorKind::InvalidInput)?;
    let server = url.socket_addrs(|| None)?;
    let server = server.first().ok_or(io::ErrorKind::NotFound)?;
    let mut stream = TcpStream::connect_timeout(server, left()?)?;
    stream.set_write_timeout(Some(left()?))?;
    let query = url.query().map(|q| format!("?{q}")).unwrap_or_default();
    // In one write: a server may answer and close after its first read, and
    // what then still arrives resets the connection.
    let request = format!(
        "GET {}{query} HTTP/1.0\r\nHost: {host}\r\nConnection: close\r\n\r\n",
        url.path()
    );
    stream.write_all(request.as_bytes())?;
    let mut answer = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    loop {
        stream.set_read_timeout(Some(left()?))?;
        match stream.read(&mut chunk)? {
            0 => break,
            read => answer.extend_from_slice(&chunk[..read]),
        }
        if answer.len() as u64 > LIST_LIMIT {
            return Err(io::ErrorKind::InvalidData.into());
        }
    }
    let body = answer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or(io::ErrorKind::InvalidData)?;
    if answer.split(|&b| b == b' ').nth(1) != Some(b"200") {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok(answer.split_off(body + 4))
}
