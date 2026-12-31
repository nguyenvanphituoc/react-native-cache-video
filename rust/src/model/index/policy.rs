//! The part of `Index` that serves the developer's eviction policy.

use std::collections::HashSet;
use std::fmt::Write as _;
use std::time::Duration;

use super::json::{parse, Json};
use super::types::{IndexError, Reply};
use super::{Index, MAX_EVICTION_TIMEOUT_MS, MAX_PROTECTED};
use crate::model::log_ring as log;
use crate::model::registry::{array, quoted};

impl Index {
    /// Lets the developer's policy pick the victims: when the cache is over
    /// its limit a request goes out with the candidates, and when no valid
    /// answer comes within `timeout_ms` (a whole number from 1 to
    /// `MAX_EVICTION_TIMEOUT_MS`) the built-in policy decides.
    pub fn set_eviction_timeout(&self, timeout_ms: f64) -> Result<(), IndexError> {
        let valid = timeout_ms.is_finite()
            && timeout_ms >= 1.0
            && timeout_ms <= MAX_EVICTION_TIMEOUT_MS
            && timeout_ms.fract() == 0.0;
        if !valid {
            return Err(IndexError::BadTimeout);
        }
        let mut inner = self.lock();
        inner.eviction = Some(Duration::from_millis(timeout_ms as u64));
        // A limit already passed is asked about at once.
        inner.evict(None);
        Ok(())
    }

    /// Puts the app's protect list in force: `keys` is a JSON array of video
    /// keys, and the list replaces the one before. A protected video is never
    /// a candidate and never deleted by a reply or by the built-in policy; a
    /// key that is not cached is ignored. Returns how many keys the list holds.
    pub fn set_protected(&self, keys: &str) -> Result<usize, IndexError> {
        let Some(Json::Arr(items)) = parse(keys) else {
            return Err(IndexError::BadProtect);
        };
        if items.len() > MAX_PROTECTED {
            return Err(IndexError::BadProtect);
        }
        let mut kept = HashSet::new();
        for item in &items {
            match item.as_str() {
                Some(key) if !key.is_empty() => kept.insert(key.to_string()),
                _ => return Err(IndexError::BadProtect),
            };
        }
        let count = kept.len();
        let mut inner = self.lock();
        // A request waiting may name a video that is now protected: the reply
        // skips it. Nothing is evicted by this call; the next write decides.
        inner.kept = kept;
        Ok(count)
    }

    /// Back to the built-in policy alone. A request waiting is settled by it.
    pub fn clear_eviction(&self) {
        let mut inner = self.lock();
        inner.eviction = None;
        if let Some(waiting) = inner.pending.take() {
            inner.expired.push(waiting.id);
            if inner.evict(waiting.spared.as_deref()) {
                inner.save();
            }
        }
    }

    /// The request for the poll, as JSON, once; `None` when none waits or it
    /// was given already.
    pub fn take_eviction_request(&self) -> Option<String> {
        let mut inner = self.lock();
        let pending = inner
            .pending
            .as_mut()
            .filter(|pending| !pending.delivered)?;
        pending.delivered = true;
        let mut text = format!(
            "{{\"id\":{},\"policy\":\"{}\",\"capacity\":{},\"entries\":{},\"bytes\":{},\"candidates\":[",
            pending.id, pending.policy, pending.capacity, pending.entries, pending.bytes
        );
        for (at, candidate) in pending.candidates.iter().enumerate() {
            if at > 0 {
                text.push(',');
            }
            let _ = write!(
                text,
                "{{\"key\":{},\"size\":{},\"count\":{},\"lastAccess\":{}}}",
                quoted(&candidate.key),
                candidate.bytes,
                candidate.count,
                candidate.at
            );
        }
        let _ = write!(
            text,
            "],\"protected\":{}}}",
            array(pending.protected.iter().map(|key| quoted(key)))
        );
        Some(text)
    }

    /// The developer's answer to request `id`: `victims` is a JSON array of
    /// keys. Valid only for the request waiting, only if it names candidates
    /// of that request once each. A video in use, or gone, is kept; the rest
    /// are evicted. The request is then settled, with no new one at once.
    pub fn reply_eviction(&self, id: u64, victims: &str) -> Reply {
        let mut inner = self.lock();
        let outcome = inner.reply(id, victims);
        if matches!(outcome, Reply::Applied { .. }) {
            inner.save();
        }
        outcome
    }

    /// The time ran out for request `id`: the built-in policy decides.
    pub(super) fn expire(&self, id: u64) {
        let mut inner = self.lock();
        if inner.pending.as_ref().map(|pending| pending.id) != Some(id) {
            return;
        }
        let Some(waiting) = inner.pending.take() else {
            return;
        };
        inner.remember_expired(id);
        inner.acting = Some(id);
        let before: HashSet<String> = inner.entries.iter().map(|e| e.key.clone()).collect();
        inner.evict_builtin(waiting.spared.as_deref());
        let gone: Vec<String> = before
            .into_iter()
            .filter(|key| inner.position(key).is_none())
            .collect();
        inner.acting = None;
        inner.reports.push(format!(
            "{{\"kind\":\"policy_fallback\",\"requestId\":{id},\"evicted\":{}}}",
            array(gone.iter().map(|key| quoted(key)))
        ));
        log::write(
            "warn",
            "policy_fallback",
            &format!(",\"requestId\":{id},\"evicted\":{}", gone.len()),
        );
        inner.save();
    }
}
