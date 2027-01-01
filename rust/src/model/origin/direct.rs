//! The transport of a build for a development machine, which has no app to make
//! the hops: a client of the core's own, for the tests. Certificate chains are
//! judged by the machine's verifier. The mobile builds hold none of this.

use std::error::Error;
use std::io;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::BodyExt;
use hyper::header::TRANSFER_ENCODING;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use reqwest::Client;
use rustls::crypto::CryptoProvider;
#[cfg(feature = "local-origins")]
use rustls::pki_types::CertificateDer;
use rustls::ClientConfig;
use rustls_platform_verifier::Verifier;

use super::guard::{is_allowed, Guard};
use super::transport::{Answer, Delimited, HopRequest, Pending, Transport};
use super::{Origin, OriginError};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// What a request says of itself when neither the player nor the app's rules
/// did: some origins refuse one that says nothing.
const AGENT: &str = "react-native-cache-video";

struct Direct {
    client: Client,
    /// For the hosts the app allows: it keeps no connection, so a host taken
    /// off the list is not reached on one made before.
    unpooled: Client,
}

impl Origin {
    /// A direct client that gives up on an origin silent for `patience`.
    pub fn with_patience(patience: Duration) -> io::Result<Self> {
        Self::guarded_by(patience, Guard::of_this_build())
    }

    /// As `with_patience`, connecting only where `guard` allows.
    pub fn guarded_by(patience: Duration, guard: Guard) -> io::Result<Self> {
        judged_by(patience, guard, Verifier::new)
    }

    /// As `guarded_by`, trusting the authority `root` (DER) beside the
    /// machine's own: a test cannot make an `https` origin otherwise.
    #[cfg(feature = "local-origins")]
    pub fn trusting(root: CertificateDer<'static>, guard: Guard) -> io::Result<Self> {
        judged_by(super::SILENCE, guard, |provider| {
            Verifier::new_with_extra_roots([root], provider)
        })
    }
}

fn judged_by(
    patience: Duration,
    guard: Guard,
    platform: impl FnOnce(Arc<CryptoProvider>) -> Result<Verifier, rustls::Error>,
) -> io::Result<Origin> {
    // Marked deprecated for lacking post-quantum key exchange; the
    // alternative provider needs CMake and is far larger.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let verifier = platform(Arc::clone(&provider)).map_err(io::Error::other)?;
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
            .dns_resolver(Arc::new(Resolver(guard)))
            .redirect(Policy::none())
    };
    let client = builder(tls.clone()).build().map_err(io::Error::other)?;
    let unpooled = builder(tls)
        .pool_max_idle_per_host(0)
        .build()
        .map_err(io::Error::other)?;
    Ok(Origin::over(Arc::new(Direct { client, unpooled }), guard))
}

impl Transport for Direct {
    fn send(&self, request: HopRequest) -> Pending {
        let client = match request.allow_private {
            true => &self.unpooled,
            false => &self.client,
        };
        let sent = client
            .request(request.method, request.url)
            .headers(request.headers)
            .send();
        Box::pin(async move {
            let mut answer = sent.await.map_err(|error| failure(&error))?;
            let status = answer.status();
            let headers = std::mem::take(answer.headers_mut());
            let body = reqwest::Body::from(answer);
            let delimited = Delimited::default();
            let chunked = headers.get(TRANSFER_ENCODING);
            if chunked
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| value.to_ascii_lowercase().contains("chunked"))
            {
                delimited.set();
            }
            Ok(Answer {
                status,
                headers,
                body: body.map_err(Into::into).boxed_unsync(),
                delimited,
                moved: None,
            })
        })
    }

    fn default_agent(&self) -> Option<&'static str> {
        Some(AGENT)
    }
}

fn failure(error: &reqwest::Error) -> OriginError {
    let refused_certificate = cause(error, &|error| {
        matches!(
            error.downcast_ref::<rustls::Error>(),
            Some(rustls::Error::InvalidCertificate(_))
        )
    });
    if refused_certificate {
        OriginError::CertificateRefused
    } else if cause(error, &|e| {
        e.downcast_ref() == Some(&OriginError::PrivateAddress)
    }) {
        OriginError::PrivateAddress
    } else {
        OriginError::Unreachable
    }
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

/// The lookup of the client: the connection can only go to what it gives, so a
/// name cannot stand for one address when judged and another when used.
struct Resolver(Guard);

impl Resolve for Resolver {
    fn resolve(&self, name: Name) -> Resolving {
        let guard = self.0;
        Box::pin(async move {
            let name = name.as_str().to_string();
            let listed = is_allowed(&name);
            let found = tokio::task::spawn_blocking(move || (guard.lookup)(&name)).await??;
            let named = !found.is_empty();
            let allowed: Vec<_> = found
                .into_iter()
                .filter(|address| listed || (guard.allows)(*address))
                .map(|address| std::net::SocketAddr::new(address, 0))
                .collect();
            if named && allowed.is_empty() {
                return Err(OriginError::PrivateAddress.into());
            }
            Ok(Box::new(allowed.into_iter()) as Addrs)
        })
    }
}
