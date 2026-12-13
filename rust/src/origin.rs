//! The client for origin servers. Certificate chains are judged by the
//! platform verifier, and only a public address is connected to. An error never
//! carries the address that was asked for.

use std::error::Error;
use std::fmt;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{
    HeaderMap, AUTHORIZATION, COOKIE, LOCATION, PROXY_AUTHORIZATION, WWW_AUTHENTICATE,
};
use reqwest::redirect::Policy;
use reqwest::{Client, Method, Response, Url};
use rustls::ClientConfig;

pub use crate::revocation::OcspOnlyPlatform;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Longest silence of an origin, before and during the body.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
/// The longest answer of an origin for one file.
const FILE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
/// Redirects followed for one request.
const MAX_REDIRECTS: usize = 10;

#[derive(Debug, PartialEq, Eq)]
pub enum OriginError {
    /// Not an `http` or `https` address with a host.
    BadAddress,
    /// The platform verifier was not started, so nothing can be checked.
    VerifierNotReady,
    CertificateRefused,
    /// The address, or what its name stands for, is not a public one.
    PrivateAddress,
    /// The answer is longer than the limit.
    TooLarge,
    Unreachable,
}

impl Error for OriginError {}

impl fmt::Display for OriginError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::BadAddress => "rncv-core: not an http or https address",
            Self::VerifierNotReady => "rncv-core: certificate verifier not initialised",
            Self::CertificateRefused => "rncv-core: origin certificate refused",
            Self::PrivateAddress => "rncv-core: private origin refused",
            Self::TooLarge => "rncv-core: origin answer too large",
            Self::Unreachable => "rncv-core: origin unreachable",
        })
    }
}

/// Which addresses an origin client connects to, and how it learns the
/// addresses of a name.
#[derive(Clone, Copy)]
pub struct Guard {
    pub allows: fn(IpAddr) -> bool,
    pub lookup: fn(&str) -> io::Result<Vec<IpAddr>>,
}

impl Guard {
    /// Public addresses only.
    pub fn public_only() -> Self {
        Self {
            allows: is_public,
            lookup: system_lookup,
        }
    }

    /// `public_only`, except in a check build with the `local-origins` feature,
    /// which also reaches the development machine's test origin.
    fn of_this_build() -> Self {
        #[cfg(feature = "local-origins")]
        return Self {
            allows: |address| address.is_loopback() || is_public(address),
            ..Self::public_only()
        };
        #[cfg(not(feature = "local-origins"))]
        Self::public_only()
    }

    /// `false` when the address names a refused host without a lookup.
    fn permits(&self, url: &Url) -> bool {
        // The parser has already made every way of writing an address one.
        let host = url.host_str().unwrap_or("");
        let literal = host.trim_start_matches('[').trim_end_matches(']');
        if let Ok(address) = literal.parse() {
            return (self.allows)(address);
        }
        let name = host.trim_end_matches('.');
        let local = name == "localhost" || name.ends_with(".localhost");
        !local || (self.allows)(Ipv4Addr::LOCALHOST.into())
    }
}

/// Whether `address` is one of the internet: not this device, not a local or
/// carrier network, not a group.
pub fn is_public(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => is_public_v4(address),
        IpAddr::V6(address) => is_public_v6(address),
    }
}

fn is_public_v4(address: Ipv4Addr) -> bool {
    let [a, b, ..] = address.octets();
    let refused = a == 0
        || address.is_private()
        || address.is_loopback()
        || address.is_link_local()
        // 100.64.0.0/10, the addresses of a carrier's own network
        || (a == 100 && (64..128).contains(&b))
        // groups, reserved and broadcast
        || a >= 224;
    !refused
}

fn is_public_v6(address: Ipv6Addr) -> bool {
    let s = address.segments();
    let v4 = |high: u16, low: u16| {
        let ([a, b], [c, d]) = (high.to_be_bytes(), low.to_be_bytes());
        Ipv4Addr::new(a, b, c, d)
    };
    match s {
        // An IPv4 address written as IPv6: the IPv4 one is connected to.
        [0, 0, 0, 0, 0, 0xffff, high, low] => is_public_v4(v4(high, low)),
        // What an IPv6-only network gives for an IPv4 address (NAT64, 6to4).
        [0x64, 0xff9b, 0, 0, 0, 0, high, low] => is_public_v4(v4(high, low)),
        [0x2002, high, low, ..] => is_public_v4(v4(high, low)),
        // unspecified, loopback and the old IPv4-compatible form
        [0, 0, 0, 0, 0, 0, ..] => false,
        // a network's own NAT64
        [0x64, 0xff9b, 1, ..] => false,
        // unique local, link local, site local, groups
        _ => !(s[0] & 0xfe00 == 0xfc00 || s[0] & 0xff80 == 0xfe80 || s[0] & 0xff00 == 0xff00),
    }
}

fn system_lookup(name: &str) -> io::Result<Vec<IpAddr>> {
    Ok((name, 0).to_socket_addrs()?.map(|a| a.ip()).collect())
}

/// The lookup of the client: the connection can only go to what it gives, so a
/// name cannot stand for one address when judged and another when used.
impl Resolve for Guard {
    fn resolve(&self, name: Name) -> Resolving {
        let guard = *self;
        Box::pin(async move {
            let name = name.as_str().to_string();
            let found = tokio::task::spawn_blocking(move || (guard.lookup)(&name)).await??;
            let named = !found.is_empty();
            let allowed: Vec<SocketAddr> = found
                .into_iter()
                .filter(|address| (guard.allows)(*address))
                .map(|address| SocketAddr::new(address, 0))
                .collect();
            if named && allowed.is_empty() {
                return Err(OriginError::PrivateAddress.into());
            }
            Ok(Box::new(allowed.into_iter()) as Addrs)
        })
    }
}

pub struct Origin {
    client: Client,
    verifier_ready: fn() -> bool,
    guard: Guard,
    file_limit: u64,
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
        Self::guarded_by(verifier_ready, patience, Guard::of_this_build())
    }

    /// As `with_patience`, connecting only where `guard` allows.
    pub fn guarded_by(
        verifier_ready: fn() -> bool,
        patience: Duration,
        guard: Guard,
    ) -> io::Result<Self> {
        // Marked deprecated for lacking post-quantum key exchange; the
        // alternative provider needs CMake and is far larger.
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let verifier = rustls_platform_verifier::Verifier::new(Arc::clone(&provider))
            .map_err(io::Error::other)?;
        #[cfg(target_os = "android")]
        let verifier = OcspOnlyPlatform::new(verifier);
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
            .dns_resolver(Arc::new(guard))
            // Redirects are followed by `request`, so that the header rules are
            // judged again for each host and the guard sees each address.
            .redirect(Policy::none())
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            client,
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
    /// answer of any other status is `Ok`. Nothing is connected for a refused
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
        let rules = crate::originheaders::current();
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
            let answer = self
                .client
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
                return Ok(answer);
            };
            if hops == MAX_REDIRECTS {
                return Err(OriginError::Unreachable);
            }
            hops += 1;
            let next = parse(next.as_str())?;
            downgraded |= crate::hop::downgrades(&url, &next);
            if downgraded || !crate::hop::same_origin(&url, &next) {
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
