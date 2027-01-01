//! The origin servers: the client, the addresses it may reach and why it gives
//! up. An error never carries the address that was asked for.

use std::error::Error;
use std::fmt;

use reqwest::StatusCode;

mod client;
mod decode;
mod guard;
mod hop;
mod revocation;

pub(crate) use client::is_web_address;
#[cfg(target_os = "android")]
pub(crate) use client::verifier_started;
pub(crate) use client::Moved;
pub use client::Origin;
pub(crate) use decode::Unpacked;
pub(crate) use guard::allow_private_hosts;
pub use guard::{is_public, Guard};
pub use revocation::OcspOnlyPlatform;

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
            Self::VerifierNotReady => "rncv-core: certificate verifier not initialised",
            Self::CertificateRefused => "rncv-core: origin certificate refused",
            Self::PrivateAddress => "rncv-core: private origin refused",
            Self::TooLarge => "rncv-core: origin answer too large",
            Self::Unreachable => "rncv-core: origin unreachable",
        })
    }
}
