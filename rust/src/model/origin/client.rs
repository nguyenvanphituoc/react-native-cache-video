//! What is asked of an origin, hop by hop: which address, with which headers,
//! and what a redirect changes. The transport only carries one hop.

use std::io;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use hyper::header::{
    HeaderValue, ACCEPT_ENCODING, AUTHORIZATION, COOKIE, LOCATION, PROXY_AUTHORIZATION, USER_AGENT,
    WWW_AUTHENTICATE,
};
use hyper::{HeaderMap, Method};
use percent_encoding::percent_decode_str;
use url::{Host, Url};

use super::decode::unpacked;
use super::guard::{is_allowed, Guard};
use super::hop;
use super::relay::Relay;
use super::transport::{Answer, HopRequest, Transport};
use super::OriginError;
use crate::model::policy::originheaders;

/// The longest answer of an origin for one file.
const FILE_LIMIT: u64 = 2 * 1024 * 1024 * 1024;
/// Redirects followed for one request.
const MAX_REDIRECTS: usize = 10;
/// Longest wait for the addresses of a name before a hop.
const LOOKUP_PATIENCE: Duration = Duration::from_secs(10);

pub struct Origin {
    transport: Arc<dyn Transport>,
    guard: Guard,
    file_limit: u64,
}

impl Origin {
    /// The origin client of this platform: the hops are made by the app. A
    /// build for a development machine, where no app attached to the relay,
    /// makes them itself.
    pub fn platform() -> io::Result<Self> {
        #[cfg(not(any(target_os = "android", target_os = "ios")))]
        if !Relay::shared().is_attached() {
            return Self::with_patience(super::SILENCE);
        }
        Ok(Self::over(
            Arc::new(Relay::shared().clone()),
            Guard::of_this_build(),
        ))
    }

    /// Hops made by `transport`, to where `guard` allows.
    pub fn over(transport: Arc<dyn Transport>, guard: Guard) -> Self {
        Self {
            transport,
            guard,
            file_limit: FILE_LIMIT,
        }
    }

    /// The same client with another longest answer.
    pub fn with_file_limit(self, file_limit: u64) -> Self {
        Self { file_limit, ..self }
    }

    pub(crate) fn file_limit(&self) -> u64 {
        self.file_limit
    }

    /// Asks the origin and follows its redirects, at most `MAX_REDIRECTS`. An
    /// answer of any other status is `Ok`. A compressed body is unpacked.
    /// Nothing is asked of a refused address. The header rules are judged
    /// again for the host of each hop: a header a rule gave is not sent to a
    /// host the rules do not name. The headers the caller gave stay on every
    /// hop, except the ones that name the origin's own credentials when the
    /// host changes.
    pub async fn request(
        &self,
        method: Method,
        address: &str,
        headers: HeaderMap,
    ) -> Result<Answer, OriginError> {
        let mut url = parse(address)?;
        let mut method = method;
        let mut base = headers;
        let rules = originheaders::current();
        let mut hops = 0;
        // After a hop from https to http the rules give nothing any more, and the
        // credential headers of the caller are gone; its other headers stay.
        let mut downgraded = false;
        loop {
            let host = url.host_str().unwrap_or("").to_string();
            let allow_private = is_allowed(&host);
            // The address written as such is not looked up, here or after a
            // redirect.
            if !self.guard.permits(&url) || !(allow_private || self.resolves_public(&url).await) {
                return Err(OriginError::PrivateAddress);
            }
            let mut sent = base.clone();
            if let (Some(rules), false) = (&rules, downgraded) {
                rules.apply(&host, &mut sent);
            }
            if sent.get(USER_AGENT).is_none_or(HeaderValue::is_empty) {
                match self.transport.default_agent() {
                    Some(agent) => sent.insert(USER_AGENT, HeaderValue::from_static(agent)),
                    None => sent.remove(USER_AGENT),
                };
            }
            // Unpacking is the core's: a platform must not ask for it itself.
            sent.entry(ACCEPT_ENCODING)
                .or_insert(HeaderValue::from_static("identity"));
            let answer = self
                .transport
                .send(HopRequest {
                    method: method.clone(),
                    url: bare(&url, &mut sent),
                    headers: sent,
                    allow_private,
                })
                .await?;
            let status = answer.status;
            let moved = matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308);
            let Some(next) = moved
                .then(|| answer.headers.get(LOCATION))
                .flatten()
                .and_then(|value| value.to_str().ok())
                .and_then(|value| url.join(value).ok())
            else {
                let mut answer = unpacked(&method, answer, self.file_limit).await;
                if hops > 0 {
                    answer.moved = Some(url.into());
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

    /// `false` when a name stands for an address that is refused. A name this
    /// device cannot look up is the platform's to try: a proxy may know it.
    async fn resolves_public(&self, url: &Url) -> bool {
        let Some(Host::Domain(name)) = url.host() else {
            return true;
        };
        let (name, lookup) = (name.to_string(), self.guard.lookup);
        let looked = tokio::task::spawn_blocking(move || lookup(&name));
        match tokio::time::timeout(LOOKUP_PATIENCE, looked).await {
            Ok(Ok(Ok(found))) => found.into_iter().all(self.guard.allows),
            _ => true,
        }
    }
}

/// The address as a hop is made to it: a name and password written in it
/// become a header, unless one is given, and the fragment stays here.
fn bare(url: &Url, headers: &mut HeaderMap) -> Url {
    let mut bare = url.clone();
    bare.set_fragment(None);
    if url.username().is_empty() && url.password().is_none() {
        return bare;
    }
    let mut named: Vec<u8> = percent_decode_str(url.username()).collect();
    named.push(b':');
    named.extend(percent_decode_str(url.password().unwrap_or("")));
    let basic = format!("Basic {}", STANDARD.encode(named));
    if let Ok(mut value) = HeaderValue::try_from(basic) {
        value.set_sensitive(true);
        headers.entry(AUTHORIZATION).or_insert(value);
    }
    // Neither fails for an address with a host.
    let _ = bare.set_username("");
    let _ = bare.set_password(None);
    bare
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
