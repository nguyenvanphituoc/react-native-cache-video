---
shaping: true
feature: "[[rust-extras]]"
status: draft
appetite: ~3 weeks (proposed, for the items chosen)
---

# Optional extras (Rust programme, pitch 5) — Shaping

> Sources: programme table in `shapeup/rust-proxy-foundation/shaping/shaping.md`;
> `docs/planning/v1/rust-mobile-video-proxy.md` sections 5.2 and 8 (branch `feat/rust-core-spike`);
> code at `origin/main` (0.5.3).
> Drafted 2026-12-10. Appetite, requirements and shape are proposals: the maintainer has not confirmed them.

## Entry condition

The measurements of `rust-release` exist. This is a menu, not a promise: at betting the maintainer
picks the items that the numbers or user requests justify. An item not picked is dropped, not queued.

## Problem Frame

Four things remain weaker than they could be. An MP4 plays from the network the first time while a
second copy downloads. Prefetch stops when the app's JavaScript is busy. A network drop in the middle
of a segment loses what had arrived. Apps that add their own network rules, such as certificate
pinning or extra request handling, cannot apply them to video.

## Appetite

~3 weeks. MP4 about 1 week, prefetch 1 week, recovery half a week, native client 1 week or more.
All four do not fit: choose at most three, or two if the native client is one.

## Requirements

Each requirement applies only if its part is picked.

- R0: An MP4 that is not yet cached downloads once while it plays, and can be seeked.
- R1: Prefetch of a list continues while JavaScript is busy, and never delays the video being watched.
- R2: After a short network loss, playback continues without downloading again what had arrived.
- R3: An app can have video requests follow its own network rules on both platforms.
- R4: An app that uses none of the four behaves as it did after `rust-cache-index`.

## Rabbit Holes

- RH1: MP4 byte ranges. Players ask for scattered ranges; some files keep their index at the end. Do not build a sparse-file store without a failing case that needs it.
- RH2: Prefetch rules already exist in `src/Provider/PrefetchWindow.ts` (window order, cancel, one level of master playlist). Port them; do not redesign.
- RH3: Recovery growing into offline download of whole videos.
- RH4: The native client streams bytes across the language boundary in two implementations; it is the largest and riskiest item.
- RH5: Size. Every item is measured against the 3 MB limit.

## No-goes

- Offline download for later viewing.
- DRM, DASH, live-stream caching.
- Background downloading while the app is not running.

## Selected Shape — Four separate parts, each with its own trigger

Rationale: the parts share no work, so each can be bet, cut or dropped alone. Rejected: one combined
"complete the core" release (no stopping point).

### Parts

| Part | What | Pick it when |
|---|---|---|
| A1 MP4 through the proxy | Play and cache in one download | Users report double downloads or slow MP4 starts |
| A2 Prefetch in the core | The window is warmed by the core | The comparison shows prefetch stalling while a list scrolls |
| A3 Network recovery | Resume a broken segment with a range request | Failed segments show up on weak networks |
| A4 Native network client | The core fetches through OkHttp or URLSession | An app needs pinning, interceptors or the system proxy |

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | MP4 once, seekable | A1 | ✅ |
| R1 | Prefetch while busy | A2 | ✅ |
| R2 | Resume after loss | A3 | ✅ |
| R3 | App network rules | A4 | ⚠️ how far each platform's client can be reused is unproven |
| R4 | No change for others | all | ✅ |

## Decisions the maintainer owes before betting

| ID | Question | Proposal |
|----|----------|----------|
| D1 | Which parts? | Decide from the `rust-release` comparison and open issues. |
| D2 | If `rust-playback` dropped app interceptors on Android and users need them, does A4 wait for this pitch? | No: raise it as its own bet. |

## Unknowns → Spike Needed?

- [SPIKE-UNRESOLVED] A4 only: streaming from OkHttp and URLSession into the core. Spike it before betting on A4.
