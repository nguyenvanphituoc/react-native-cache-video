//! The origin servers: what is asked of them, the addresses that may be reached,
//! the transport that carries a hop and why a request gives up. An error never
//! carries the address that was asked for.

use std::error::Error;
use std::fmt;

use hyper::StatusCode;

mod client;
mod decode;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod direct;
mod guard;
mod hop;
mod relay;
mod relayed_hop;
mod transport;

pub(crate) use client::is_web_address;
pub use client::Origin;
pub(crate) use guard::allow_private_hosts;
pub use guard::{is_public, Guard};
pub use relay::{Flow, Platform, Relay, DECODED, DELIMITED, SILENCE};
pub use transport::{Answer, BoxError, Delimited, HopBody, HopRequest, Pending, Transport};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OriginError {
    /// Not an `http` or `https` address with a host.
    BadAddress,
    /// The app's platform gave no transport, so nothing can be asked.
    NotReady,
    CertificateRefused,
    /// The address, or what its name stands for, is not a public one.
    PrivateAddress,
    /// The answer is longer than the limit.
    TooLarge,
    Unreachable,
}

impl OriginError {
    /// The status a player is answered with.
    pub(crate) fn status(&self) -> StatusCode {
        match self {
            Self::BadAddress => StatusCode::BAD_REQUEST,
            Self::PrivateAddress => StatusCode::FORBIDDEN,
            _ => StatusCode::BAD_GATEWAY,
        }
    }
}

impl Error for OriginError {}

impl fmt::Display for OriginError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::BadAddress => "rncv-core: not an http or https address",
            Self::NotReady => "rncv-core: network transport not initialised",
            Self::CertificateRefused => "rncv-core: origin certificate refused",
            Self::PrivateAddress => "rncv-core: private origin refused",
            Self::TooLarge => "rncv-core: origin answer too large",
            Self::Unreachable => "rncv-core: origin unreachable",
        })
    }
}
