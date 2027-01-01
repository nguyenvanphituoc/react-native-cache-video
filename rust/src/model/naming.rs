//! What the cache names of a playlist's lines come from. Usually the address it
//! was asked for. After a redirect to another folder, where it was found is not
//! stable (a CDN node, a token in the path), and the folder asked for may hold
//! other playlists too: the lines are then named under the playlist itself.

use crate::model::playlist::absolute;
use crate::model::policy::cache_name::{self, Address};

pub(crate) struct Naming {
    base: Address,
    /// Relative lines are named under `base`, whatever host serves them.
    under: bool,
}

impl Naming {
    /// The naming of the playlist requested as `address`, known by the stable
    /// address `asked`, whose lines resolve against `served_from`.
    pub fn of(address: &str, asked: &str, served_from: &Address, denylist: &[String]) -> Self {
        let parsed = cache_name::parse(asked);
        let key = cache_name::file_name(asked, denylist);
        match (parsed, key) {
            (Some(mut base), Some(key))
                if asked != address || folder(&base) != folder(served_from) =>
            {
                base.path = format!("{}/{key}/", base.path);
                Self { base, under: true }
            }
            _ => Self {
                base: Address {
                    scheme: served_from.scheme.clone(),
                    host: served_from.host.clone(),
                    path: served_from.path.clone(),
                    query: served_from.query.clone(),
                },
                under: false,
            },
        }
    }

    /// The address that `reference` is named by.
    pub fn address_of(&self, reference: &str) -> Option<String> {
        let first = reference.split(['/', '?', '#']).next().unwrap_or(reference);
        let relative = !first.contains(':') && !reference.starts_with("//");
        match self.under && relative {
            true => absolute(reference.trim_start_matches('/'), &self.base),
            false => absolute(reference, &self.base),
        }
    }
}

fn folder(address: &Address) -> (&str, &str, &str) {
    let path = &address.path[..=address.path.rfind('/').unwrap_or(0)];
    (&address.scheme, &address.host, path)
}
