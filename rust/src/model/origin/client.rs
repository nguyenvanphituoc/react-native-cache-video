//! The client for origin servers. Certificate chains are judged by the
//! platform verifier, and only a public address is connected to.

use std::error::Error;
use std::io;
#[cfg(target_os = "android")]
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::{
    HeaderMap, HeaderValue, AUTHORIZATION, COOKIE, LOCATION, PROXY_AUTHORIZATION, USER_AGENT,
    WWW_AUTHENTICATE,
};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Response, Url};
use rustls::crypto::CryptoProvider;
#[cfg(all(feature = "local-origins", not(target_os = "android")))]
use rustls::pki_types::CertificateDer;
use rustls::ClientConfig;
use rustls_platform_verifier::Verifier;

use super::decode::unpacked;
use super::guard::{is_allowed, Guard};
use super::hop;
#[cfg(target_os = "android")]
use super::revocation::OcspOnlyPlatform;
use super::OriginError;
use crate::model::policy::originheaders;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest silence of an origin, before and during the body.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// The longest answer of an origin for one file.
const FILE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
/// Redirects followed for one request.
const MAX_REDIRECTS: usize = 10;

/// What a request says of itself when neither the player nor the app's rules
/// did: some origins refuse one that says nothing.
const AGENT: &str = "react-native-cache-video";

/// The address an answer came from, noted on it after a redirect.
#[derive(Clone)]
pub(crate) struct Moved(pub(crate) String);

/// Set once the Android verifier has had its start-up, which only Java can give.
#[cfg(target_os = "android")]
static VERIFIER_STARTED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "android")]
pub(crate) fn verifier_started() {
    VERIFIER_STARTED.store(true, Ordering::Release);
}

pub struct Origin {
    client: Client,
    /// For the hosts the app allows: it keeps no connection, so a host taken
    /// off the list is not reached on one made before.
    unpooled: Client,
    verifier_ready: fn() -> bool,
    guard: Guard,
    file_limit: u64,
}

impl Origin {
    /// The origin client of this platform.
    pub fn platform() -> io::Result<Self> {
        // The Android verifier panics when used before its start-up.
        #[cfg(target_os = "android")]
        let ready = || VERIFIER_STARTED.load(Ordering::Acquire);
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
        Self::guarded_by(verifier_ready, patience, Guard::of_this_build())
    }

    /// As `with_patience`, connecting only where `guard` allows.
    pub fn guarded_by(
        verifier_ready: fn() -> bool,
        patience: Duration,
        guard: Guard,
    ) -> io::Result<Self> {
        Self::judged_by(verifier_ready, patience, guard, Verifier::new)
    }

    /// As `guarded_by`, trusting the authority `root` (DER) beside the
    /// platform's own: a test cannot make an `https` origin otherwise. A
    /// shipped core is built without it.
    #[cfg(all(feature = "local-origins", not(target_os = "android")))]
    pub fn trusting(root: CertificateDer<'static>, guard: Guard) -> io::Result<Self> {
        Self::judged_by(
            || true,
            READ_TIMEOUT,
            guard,
            |provider| Verifier::new_with_extra_roots([root], provider),
        )
    }

    fn judged_by(
        verifier_ready: fn() -> bool,
        patience: Duration,
        guard: Guard,
        platform: impl FnOnce(Arc<CryptoProvider>) -> Result<Verifier, rustls::Error>,
    ) -> io::Result<Self> {
        // Marked deprecated for lacking post-quantum key exchange; the
        // alternative provider needs CMake and is far larger.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let verifier = platform(Arc::clone(&provider)).map_err(io::Error::other)?;
        #[cfg(target_os = "android")]
        let verifier = OcspOnlyPlatform::new(verifier);
        let tls = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth();
        let builder = |tls: ClientConfig| {
            Client::builder()
                .use_preconfigured_tls(tls)
                .connect_timeout(CONNECT_TIMEOUT)
                .read_timeout(patience)
                .no_proxy()
                .dns_resolver(Arc::new(guard))
                // Redirects are followed by `request`, so that the header rules
                // are judged again for each host and the guard sees each address.
                .redirect(Policy::none())
        };
        let client = builder(tls.clone()).build().map_err(io::Error::other)?;
        let unpooled = builder(tls)
            .pool_max_idle_per_host(0)
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            client,
            unpooled,
            verifier_ready,
            guard,
            file_limit: FILE_LIMIT,
        })
    }

    /// The same client with another longest answer.
    pub fn with_file_limit(self, file_limit: u64) -> Self {
        Self { file_limit, ..self }
    }

    pub(crate) fn file_limit(&self) -> u64 {
        self.file_limit
    }

    /// Asks the origin and follows its redirects, at most `MAX_REDIRECTS`. An
    /// answer of any other status is `Ok`. A compressed body is unpacked. Nothing is connected for a refused
    /// address or while the verifier is not ready. The header rules are judged
    /// again for the host of each hop: a header a rule gave is not sent to a
    /// host the rules do not name. The headers the caller gave stay on every
    /// hop, except the ones that name the origin's own credentials when the
    /// host changes.
    pub async fn request(
        &self,
        method: Method,
        address: &str,
        headers: HeaderMap,
    ) -> Result<Response, OriginError> {
        let mut url = parse(address)?;
        let mut method = method;
        let mut base = headers;
        let rules = originheaders::current();
        let mut hops = 0;
        // After a hop from https to http the rules give nothing any more, and the
        // credential headers of the caller are gone; its other headers stay.
        let mut downgraded = false;
        loop {
            // The address written as such is not looked up, here or after a
            // redirect.
            if !self.guard.permits(&url) {
                return Err(OriginError::PrivateAddress);
            }
            // Plain addresses too: an origin may redirect them to https.
            if !(self.verifier_ready)() {
                return Err(OriginError::VerifierNotReady);
            }
            let mut sent = base.clone();
            if let (Some(rules), Some(host), false) = (&rules, url.host_str(), downgraded) {
                rules.apply(host, &mut sent);
            }
            if sent.get(USER_AGENT).is_none_or(HeaderValue::is_empty) {
                sent.insert(USER_AGENT, HeaderValue::from_static(AGENT));
            }
            let client = match url.host_str().is_some_and(is_allowed) {
                true => &self.unpooled,
                false => &self.client,
            };
            let answer = client
                .request(method.clone(), url.clone())
                .headers(sent)
                .send()
                .await
                .map_err(|error| {
                    if certificate_refused(&error) {
                        OriginError::CertificateRefused
                    } else if cause(&error, &|e| {
                        e.downcast_ref() == Some(&OriginError::PrivateAddress)
                    }) {
                        OriginError::PrivateAddress
                    } else {
                        OriginError::Unreachable
                    }
                })?;
            let status = answer.status();
            let moved = matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308);
            let Some(next) = moved
                .then(|| answer.headers().get(LOCATION))
                .flatten()
                .and_then(|value| value.to_str().ok())
                .and_then(|value| url.join(value).ok())
            else {
                let mut answer = unpacked(&method, answer, self.file_limit).await;
                if hops > 0 {
                    answer.extensions_mut().insert(Moved(url.into()));
                }
                return Ok(answer);
            };
            if hops == MAX_REDIRECTS {
                return Err(OriginError::Unreachable);
            }
            hops += 1;
            let next = parse(next.as_str())?;
            downgraded |= hop::downgrades(&url, &next);
            if downgraded || !hop::same_origin(&url, &next) {
                for name in [AUTHORIZATION, COOKIE, PROXY_AUTHORIZATION, WWW_AUTHENTICATE] {
                    base.remove(name);
                }
            }
            if status.as_u16() == 303 && method != Method::HEAD {
                method = Method::GET;
            }
            url = next;
        }
    }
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
    cause(error, &|error| {
        matches!(
            error.downcast_ref::<rustls::Error>(),
            Some(rustls::Error::InvalidCertificate(_))
        )
    })
}

/// Whether `error` or one of its causes is what `wanted` looks for.
fn cause(error: &(dyn Error + 'static), wanted: &dyn Fn(&(dyn Error + 'static)) -> bool) -> bool {
    if wanted(error) {
        return true;
    }
    // `source()` of an I/O error skips the error it wraps.
    let wrapped = error
        .downcast_ref::<io::Error>()
        .and_then(io::Error::get_ref);
    if wrapped.is_some_and(|inner| cause(inner, wanted)) {
        return true;
    }
    error.source().is_some_and(|source| cause(source, wanted))
}
