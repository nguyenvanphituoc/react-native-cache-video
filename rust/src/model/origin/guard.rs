//! Which addresses the origin client connects to: only public ones.

use std::collections::BTreeSet;
use std::io;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::sync::{PoisonError, RwLock};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::Url;

use super::OriginError;

/// The hosts the app lets the core reach at any address.
static ALLOWED: RwLock<BTreeSet<String>> = RwLock::new(BTreeSet::new());

/// One way to write a host: no brackets, no dot at the end, lower case.
fn host_key(host: &str) -> String {
    let host = host.trim_start_matches('[').trim_end_matches(']');
    match host.parse::<Ipv6Addr>() {
        Ok(address) => address.to_string(),
        Err(_) => host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase(),
    }
}

/// `entry` as one exact host: a name or an IP address, with nothing around it.
fn exact_host(entry: &str) -> Option<String> {
    let inside = entry
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'));
    if inside.unwrap_or(entry).parse::<Ipv6Addr>().is_ok() {
        return Some(host_key(entry));
    }
    let name = entry.strip_suffix('.').unwrap_or(entry);
    let plain = |label: &str| {
        !label.is_empty()
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_".contains(c))
    };
    name.split('.').all(plain).then(|| host_key(name))
}

/// Puts the hosts in force, in place of the ones before. `Err` is the position
/// of an entry that is not one exact host; nothing changes then.
pub(crate) fn allow_private_hosts(hosts: &[String]) -> Result<usize, usize> {
    let mut allowed = BTreeSet::new();
    for (at, entry) in hosts.iter().enumerate() {
        allowed.insert(exact_host(entry).ok_or(at)?);
    }
    let count = allowed.len();
    *ALLOWED.write().unwrap_or_else(PoisonError::into_inner) = allowed;
    Ok(count)
}

/// Whether the app named `host`.
pub(super) fn is_allowed(host: &str) -> bool {
    let allowed = ALLOWED.read().unwrap_or_else(PoisonError::into_inner);
    allowed.contains(&host_key(host))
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
    pub(super) fn of_this_build() -> Self {
        #[cfg(feature = "local-origins")]
        return Self {
            allows: |address| address.is_loopback() || is_public(address),
            ..Self::public_only()
        };
        #[cfg(not(feature = "local-origins"))]
        Self::public_only()
    }

    /// `false` when the address names a refused host without a lookup.
    pub(super) fn permits(&self, url: &Url) -> bool {
        // The parser has already made every way of writing an address one.
        let host = url.host_str().unwrap_or("");
        if is_allowed(host) {
            return true;
        }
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
            let listed = is_allowed(&name);
            let found = tokio::task::spawn_blocking(move || (guard.lookup)(&name)).await??;
            let named = !found.is_empty();
            let allowed: Vec<SocketAddr> = found
                .into_iter()
                .filter(|address| listed || (guard.allows)(*address))
                .map(|address| SocketAddr::new(address, 0))
                .collect();
            if named && allowed.is_empty() {
                return Err(OriginError::PrivateAddress.into());
            }
            Ok(Box::new(allowed.into_iter()) as Addrs)
        })
    }
}
