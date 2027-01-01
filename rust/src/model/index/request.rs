//! The request the developer's policy is asked, and its answer.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::time::Duration;

use super::json::{parse, Json};
use super::state::{Candidate, Entry, Inner, Pending};
use super::types::{PolicyKind, Reply};
use super::{EVICTION_REQUESTS, MAX_CANDIDATES};
use crate::model::log_ring as log;
use crate::model::registry::quoted;

impl Inner {
    /// Sends one request to the developer's policy, unless one waits, and
    /// starts the clock that ends in the built-in policy.
    pub(super) fn ask(&mut self, spared: Option<&str>, timeout: Duration) {
        if self.pending.is_some() || !self.over_limit() {
            return;
        }
        let protected = self.protected();
        let counts: HashMap<&str, u64> = self
            .counts
            .iter()
            .map(|(key, count)| (key.as_str(), *count))
            .collect();
        // The files nobody listed come first: they are the first to go.
        let loose = self.entries.iter().filter(|entry| entry.loose);
        let listed = self.entries.iter().filter(|entry| !entry.loose);
        let unfit = match self.kind {
            PolicyKind::Lfu => self.uncounted(),
            _ => HashSet::new(),
        };
        let candidates: Vec<Candidate> = loose
            .chain(listed)
            .filter(|entry| {
                Some(entry.key.as_str()) != spared
                    && !protected.contains(&entry.key)
                    && !unfit.contains(&entry.key)
            })
            .take(MAX_CANDIDATES)
            .map(|entry| Candidate {
                key: entry.key.clone(),
                bytes: entry.bytes(),
                count: counts.get(entry.key.as_str()).copied().unwrap_or(0),
                at: entry.at,
            })
            .collect();
        if candidates.is_empty() {
            return;
        }
        let id = EVICTION_REQUESTS.fetch_add(1, Ordering::Relaxed);
        let mut protected: Vec<String> = protected.into_iter().collect();
        protected.extend(spared.map(String::from));
        protected.sort();
        protected.dedup();
        self.pending = Some(Pending {
            id,
            spared: spared.map(String::from),
            candidates,
            protected,
            policy: self.kind.name(),
            capacity: self.capacity,
            entries: self.entries.len(),
            bytes: self.entries.iter().map(Entry::bytes).sum(),
            delivered: false,
        });
        log::write("info", "eviction_request", &format!(",\"requestId\":{id}"));
        let me = self.me.clone();
        std::thread::spawn(move || {
            std::thread::sleep(timeout);
            if let Some(index) = me.upgrade() {
                index.expire(id);
            }
        });
    }

    /// The answer to a request; see `Index::reply_eviction`.
    pub(super) fn reply(&mut self, id: u64, victims: &str) -> Reply {
        let waiting = self.pending.as_ref().map(|pending| pending.id);
        if waiting != Some(id) {
            let reason = if self.expired.contains(&id) {
                "late"
            } else {
                "unknown-request"
            };
            log::write(
                "warn",
                "eviction_reply_dropped",
                &format!(",\"requestId\":{id},\"reason\":\"{reason}\""),
            );
            return Reply::Dropped(reason);
        }
        let named = match self.named(victims) {
            Ok(named) => named,
            Err(reason) => {
                log::write(
                    "warn",
                    "eviction_reply_rejected",
                    &format!(",\"requestId\":{id},\"reason\":\"{reason}\""),
                );
                return Reply::Rejected(reason);
            }
        };
        let spared = self.pending.take().and_then(|waiting| waiting.spared);
        let protected = self.protected();
        self.acting = Some(id);
        let (mut evicted, mut skipped) = (0, 0);
        for key in named {
            if protected.contains(&key)
                || Some(&key) == spared.as_ref()
                || self.position(&key).is_none()
            {
                skipped += 1;
                log::write(
                    "info",
                    "eviction_skipped",
                    &format!(",\"requestId\":{id},\"key\":{}", quoted(&key)),
                );
            } else {
                self.evict_one(&key);
                evicted += 1;
            }
        }
        self.acting = None;
        Reply::Applied { evicted, skipped }
    }

    /// The keys the answer names, when it is a list of distinct candidates of
    /// the request waiting.
    pub(super) fn named(&self, victims: &str) -> Result<Vec<String>, &'static str> {
        let Some(Json::Arr(items)) = parse(victims) else {
            return Err("not-a-list");
        };
        let Some(waiting) = &self.pending else {
            return Err("unknown-request");
        };
        let mut seen = HashSet::new();
        let mut keys = Vec::new();
        for item in &items {
            let Some(key) = item.as_str() else {
                return Err("not-a-key");
            };
            if !seen.insert(key) {
                return Err("duplicate-key");
            }
            // A video that may not go can be named; it is kept.
            if !waiting.candidates.iter().any(|c| c.key == key)
                && !waiting.protected.iter().any(|p| p == key)
            {
                return Err("unknown-key");
            }
            keys.push(key.to_string());
        }
        Ok(keys)
    }
}
