---
shaping: true
feature: "[[rust-cache-index]]"
status: draft
appetite: ~4 weeks (proposed)
---

# Cache index in Rust (Rust programme, pitch 4) — Shaping

> Sources: programme table in `shapeup/rust-proxy-foundation/shaping/shaping.md`;
> `docs/planning/v1/rust-mobile-video-proxy.md` sections 5.1 and 8 (branch `feat/rust-core-spike`);
> code at `origin/main` (0.5.3).
> Drafted 2026-12-10. Appetite, requirements and shape are proposals: the maintainer has not confirmed them.

## Entry condition

`rust-release` is shipped.

## Source gap

The programme table says this pitch covers REQ-021, REQ-043 and REQ-050 of the feature breakdown.
That breakdown is kept outside the repository, so **their text is unknown**. The requirements below come
from the research note. Compare them with the three clauses before betting.

## Problem Frame

Two parts of the library keep track of the same cached files: one serves them, the other decides what
to delete. While the app is busy or its JavaScript is paused, nothing is evicted and the records fall
behind the disk. A crash between the two leaves files that nothing counts.

## Appetite

~4 weeks. Rough split: 1.5 weeks index and migration, 1 week eviction, 1 week public calls and
events, half a week checks.

## Requirements

- R0: One record decides what is cached; after a forced kill it matches the files on disk at next start.
- R1: The size or count limit holds while JavaScript is busy.
- R2: An upgrade keeps the cache: no video downloads again.
- R3: `FreePolicy`, `LFUPolicy` (by count) and `LFUSizePolicy` (by size) keep their behaviour.
- R4: A video being played or downloaded is never evicted.
- R5: `clearCache`, `removeCachedVideo`, `preCacheFor`, `preCacheForList` and `usePrefetch` behave as before, and a removed video does not come back.
- R6: Cache status events are still emitted.

## Rabbit Holes

- RH1: Custom `MemoryCachePolicyInterface` and `MemoryCacheDelegate` are public. Calling JavaScript on every access undoes R1 (see D1).
- RH2: MP4 caching and prefetch still download from JavaScript. They must register through the index, not write beside it.
- RH3: Choosing a database. Start with one file written atomically; change only if a measurement shows a problem.
- RH4: Eviction order. `LFUPolicy` has special cases fixed in 0.5.3 (the entry being read, a video still downloading). Port its tests first.
- RH5: The existing registry also stores byte-range totals. Losing them turns ranged hits into 200 answers.
- RH6: A damaged or unknown registry must not delete the cache without notice.
- RH7: `rust-playback` keeps the JavaScript proxy for apps with the option off or a `urlKeyExtractor`. It still needs the JavaScript registry (see D3).

## No-goes

- New eviction policies.
- Moving MP4 downloads or prefetch into the core (pitch 5).
- A cache statistics API beyond what exists.
- Changing cache keys or file names.

## Selected Shape — The core owns the index, JavaScript asks

Rationale: the part that writes and serves the files is the one that can evict them without a race.
Rejected: keep the index in JavaScript (R1 fails); two synchronised indexes (R0 fails).

### Parts

- A1 Index — stored by the core, written atomically, reconciled with the disk at start.
- A2 Migration — the existing registry is read once and carried over, range totals included.
- A3 Eviction — the three built-in policies run in the core, respecting files in use.
- A4 Commands — removal, clearing and registration of JavaScript downloads go through the bridge; events come back.
- A5 Retire — the JavaScript registry, generation guard and verified write are removed only if nothing uses them (D3).

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | One record, matches disk | A1, A5 | ⚠️ depends on D3 |
| R1 | Limit holds while busy | A3 | ✅ |
| R2 | Cache kept on upgrade | A2 | ✅ |
| R3 | Built-in policies unchanged | A3 | ✅ |
| R4 | In-use files kept | A3 | ✅ |
| R5 | Public calls unchanged | A4 | ✅ |
| R6 | Events | A4 | ✅ |

## Decisions the maintainer owes before betting

| ID | Question | Proposal |
|----|----------|----------|
| D1 | What happens to apps with their own cache policy? | Deprecate in `rust-release`; drop here in a breaking version. Without that deprecation, this pitch needs a second path and more time. |
| D2 | What do REQ-021, REQ-043 and REQ-050 say? | Add the breakdown to `docs/planning/v1/` and re-check this document. |
| D3 | Is the JavaScript proxy removed before this pitch? | Decide at betting. If it stays, either both proxies use the core's index or the limit and R0 apply only with Rust playback on. |

## Unknowns → Spike Needed?

None before building.
