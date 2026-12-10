//! The client for origin servers. Certificate chains are judged by the
//! platform verifier. An error never carries the address that was asked for.

use std::error::Error;
use std::fmt;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::HeaderMap;
use reqwest::{Client, Method, Response, Url};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::server::ParsedCertificate;
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, SignatureScheme};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest silence of an origin, before and during the body.
const READ_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, PartialEq, Eq)]
pub enum OriginError {
    /// Not an `http` or `https` address with a host.
    BadAddress,
    /// The platform verifier was not started, so nothing can be checked.
    VerifierNotReady,
    CertificateRefused,
    Unreachable,
}

impl fmt::Display for OriginError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::BadAddress => "rncv-core: not an http or https address",
            Self::VerifierNotReady => "rncv-core: certificate verifier not initialised",
            Self::CertificateRefused => "rncv-core: origin certificate refused",
            Self::Unreachable => "rncv-core: origin unreachable",
        })
    }
}

pub struct Origin {
    client: Client,
    verifier_ready: fn() -> bool,
}

impl Origin {
    /// The origin client of this platform.
    pub fn platform() -> io::Result<Self> {
        // The Android verifier panics when used before its start-up.
        #[cfg(target_os = "android")]
        let ready = crate::android::verifier_ready;
        #[cfg(not(target_os = "android"))]
        let ready = || true;
        Self::with_readiness(ready)
    }

    /// `verifier_ready` is asked before every request.
    pub fn with_readiness(verifier_ready: fn() -> bool) -> io::Result<Self> {
        Self::with_patience(verifier_ready, READ_TIMEOUT)
    }

    /// As `with_readiness`, giving up on an origin that is silent for
    /// `patience`.
    pub fn with_patience(verifier_ready: fn() -> bool, patience: Duration) -> io::Result<Self> {
        // Marked deprecated for lacking post-quantum key exchange; the
        // alternative provider needs CMake and is far larger.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let verifier = rustls_platform_verifier::Verifier::new(Arc::clone(&provider))
            .map_err(io::Error::other)?;
        #[cfg(target_os = "android")]
        let verifier = OcspOnlyPlatform(verifier);
        let tls = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth();
        let client = Client::builder()
            .use_preconfigured_tls(tls)
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(patience)
            .no_proxy()
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            client,
            verifier_ready,
        })
    }

    /// Asks the origin. An answer of any status is `Ok`. Nothing is connected
    /// for a refused address or while the verifier is not ready.
    pub async fn request(
        &self,
        method: Method,
        address: &str,
        headers: HeaderMap,
    ) -> Result<Response, OriginError> {
        let url = parse(address)?;
        // Plain addresses too: an origin may redirect them to https.
        if !(self.verifier_ready)() {
            return Err(OriginError::VerifierNotReady);
        }
        let request = self.client.request(method, url).headers(headers);
        request.send().await.map_err(|error| {
            if certificate_refused(&error) {
                OriginError::CertificateRefused
            } else {
                OriginError::Unreachable
            }
        })
    }
}

/// For a platform verifier whose revocation step speaks only OCSP, as Android's
/// does: it reports a certificate that names no OCSP responder (CRL only, as
/// many public authorities now issue them) as revoked, whatever its state.
///
/// Only that case is let through: reported revoked, nothing stapled, no
/// responder named. Android reports it after it has accepted the chain, the
/// dates and the key usage; the host name, which the platform verifier checks
/// only after a clean answer, is checked here. Every other answer stands.
#[derive(Debug)]
pub struct OcspOnlyPlatform<V>(pub V);

impl<V: ServerCertVerifier> ServerCertVerifier for OcspOnlyPlatform<V> {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let answer =
            self.0
                .verify_server_cert(end_entity, intermediates, server_name, ocsp_response, now);
        match answer {
            Err(rustls::Error::InvalidCertificate(CertificateError::Revoked))
                if ocsp_response.is_empty() && !names_ocsp_responder(end_entity) =>
            {
                let certificate = ParsedCertificate::try_from(end_entity)?;
                rustls::client::verify_server_name(&certificate, server_name)?;
                Ok(ServerCertVerified::assertion())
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
        self.0.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.0.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.supported_verify_schemes()
    }
}

/// Whether the certificate holds the object identifier of an OCSP access
/// method, 1.3.6.1.5.5.7.48.1. DER has one way to write it.
fn names_ocsp_responder(certificate: &[u8]) -> bool {
    const OCSP: [u8; 10] = [0x06, 0x08, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x30, 0x01];
    certificate.windows(OCSP.len()).any(|window| window == OCSP)
}

/// Whether `request` would try to connect for this address.
pub(crate) fn is_web_address(address: &str) -> bool {
    parse(address).is_ok()
}

fn parse(address: &str) -> Result<Url, OriginError> {
    // The URL parser would read `http:///name` or `http:name` as host `name`.
    let (scheme, rest) = address.split_once("://").ok_or(OriginError::BadAddress)?;
    let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    if !web || rest.starts_with(['/', '\\']) {
        return Err(OriginError::BadAddress);
    }
    let url = Url::parse(address).map_err(|_| OriginError::BadAddress)?;
    match url.host_str() {
        Some(host) if !host.is_empty() => Ok(url),
        _ => Err(OriginError::BadAddress),
    }
}

/// Whether the chain of causes holds a refused certificate.
fn certificate_refused(error: &(dyn Error + 'static)) -> bool {
    if let Some(tls) = error.downcast_ref::<rustls::Error>() {
        return matches!(tls, rustls::Error::InvalidCertificate(_));
    }
    // `source()` of an I/O error skips the error it wraps.
    let wrapped = error
        .downcast_ref::<io::Error>()
        .and_then(io::Error::get_ref);
    if wrapped.is_some_and(|inner| certificate_refused(inner)) {
        return true;
    }
    error.source().is_some_and(certificate_refused)
}
