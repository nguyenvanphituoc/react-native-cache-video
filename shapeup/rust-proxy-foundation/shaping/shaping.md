---
shaping: true
feature: "[[rust-proxy-foundation]]"
status: shaped
appetite: ~6 weeks
---

# Safe proxy and proof (Rust programme, pitch 1) — Shaping

> Sources: `docs/planning/v1/` (feature breakdown and research note), code at `b0067d0` (0.5.1).
> Shaped 2026-12-07.

## Programme sequence

The material in `docs/planning/v1/` is a staged programme. Only pitch 1 is shaped. Each later
pitch is bet separately, and its appetite is set then.

| # | Pitch | Covers | Needs |
|---|---|---|---|
| 1 | Safe proxy and proof (this document) | quick fixes, baseline, Rust spike | — |
| 2 | Rust playback | playlists, streaming, byte ranges, reuse of the existing cache | "go" from pitch 1 |
| 3 | Rust release | protection of the proxy, packaging, security test, release, comparison with the baseline | pitch 2 |
| 4 | Cache index in Rust | REQ-021, REQ-043, REQ-050 | pitch 3 |
| 5 | Optional extras | MP4 through the proxy, prefetch, network recovery, native network client | measurements from pitch 3 |

## Problem Frame

Apps that use react-native-cache-video expose their video proxy to other devices on the same
network, announce it there, and leave some requests without any answer. Maintainers cannot yet
say whether one shared Rust core is feasible or worth building: there is no recorded baseline,
no proof on real phones, and the team does not write Rust yet.

## Appetite

~6 weeks. Rough split: 1 week fixes and release, 1 week baseline, 3 weeks spike including
learning Rust, 1 week report and slack.

## Requirements

- R0: Another device on the same network cannot reach the proxy. (REQ-001)
- R1: The app does not announce itself on the local network, and iOS shows no Local Network prompt. (REQ-002)
- R2: Simultaneous requests each get their own response, with no crash and no busy waiting. (REQ-003)
- R3: A request type nothing serves is refused at once and never stays open. (REQ-044)
- R4: No cached file is named after a raw web address, and none is written outside the cache folder. (REQ-045)
- R5: An app on 0.5.1 upgrades with no code change and keeps its cache; the fixes release on their own, ahead of the Rust work. (REQ-014, REQ-016)
- R6: Baseline numbers are recorded on 0.5.1 and on the fixed version, on a real iPhone and a mid-range Android phone: time to first byte, JavaScript memory while scrolling, peak memory on 1080p HLS, cache hit rate. (REQ-030)
- R7: A video held on the phone plays and seeks on both phones, served by a Rust core started from the library. (REQ-029)
- R8: A written go/no-go covers size per processor type, start time, byte-range answers, 16 KB memory pages and certificate checking. (REQ-029)

## Rabbit Holes

- RH1: Spike growing into the data plane — it serves a prepared sample only; no playlist rewriting, no streaming from an origin.
- RH2: Certificate check growing into an origin client — one HTTPS test request only.
- RH3: Build tooling and binding generators — hand-written bridge code, no generator.
- RH4: Automated measurement tooling — one timing check in the example app plus the platform profilers by hand.
- RH5: Custom cache-key functions — their output is the file name today (`src/Utils/cacheKeyPolicy.ts`). Safe names must stay unchanged so existing caches survive.
- RH6: Learning Rust comes out of the same 6 weeks, and no Rust toolchain was installed on the shaping machine.
- RH7: `BridgeServer` is public API (`src/Libs/index.ts`) with `post`, `put`, `delete` and `patch`. Refusing those natively on iOS would break apps.
- RH8: A "no handler" refusal must fire only when no handler matches. The built-in handler answers asynchronously, so "not yet answered" is not "unhandled".

## No-goes

- Playlist rewriting or origin streaming in Rust (pitch 2).
- Cache index in Rust (pitch 4).
- A secret parameter per server start (pitch 3, undecided).
- MP4 through the proxy, prefetch in the core (pitch 5).
- Publishing Rust binaries in the npm package.
- Replacing the proxy with the cache built into each platform player.
- A formal security test round on the fixes: no tester is named and the test plan file is absent.

## Selected Shape — Release the fixes, spike on a side branch

Rationale: the security fix does not wait on Rust, and the spike answers its questions without
reaching library users. Rejected: spike first (delays the fix); a standalone spike app (does not
prove the core can be started from the library).

### Parts

- A1 Local only — both servers accept connections from the phone only; Bonjour is removed; the service name is still accepted and ignored.
- A2 Always answer — safe waiting, waiting requests answered on stop, unserved request types refused at once. Android refuses everything except `GET` and `HEAD` natively; iOS keeps passing other types to the library, which refuses those no handler matches.
- A3 Safe file names — a request whose cache key cannot be derived is refused; a file name is never a raw address; safe custom names are unchanged and unsafe ones are hashed.
- A4 Patch release — A1 to A3 ship on their own.
- A5 Baseline — a written measurement procedure on the example app, run on 0.5.1 and on the patch.
- A6 Spike — on a side branch that is never published: a Rust server on the phone serves a prepared HLS sample with relative addresses and one MP4 file (byte ranges), started through hand-written bridge code; one HTTPS test request.
- A7 Report — go/no-go for pitch 2.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | Not reachable from other devices | A1 | ✅ |
| R1 | No network announcement | A1 | ✅ |
| R2 | Each request gets its own response | A2 | ✅ |
| R3 | Unserved request types refused | A2 | ✅ |
| R4 | No file named after a raw address | A3 | ✅ |
| R5 | No code change, cache kept | A1, A2, A3, A4 | ✅ |
| R6 | Baseline before and after | A5 | ✅ |
| R7 | Rust core plays and seeks | A6 | ✅ (proven only on phones) |
| R8 | Written go/no-go | A6, A7 | ✅ |

## Assumptions

- Two engineers, with a real iPhone and a mid-range Android phone available from the start.
- Custom cache keys that are unsafe as file names download their video again once; the release notes say so.

## Unknowns → Spike Needed?

None before building. The Rust feasibility questions are the content of A6.

## Open items (not blocking this pitch)

- The security test plan referenced by the feature breakdown is not in `docs/planning/v1/`.
- Performance targets and the security tester are undecided (needed by pitch 3).
- The breakdown marks the behaviour in R3 and R4 as awaiting a decision (OD-08). This pitch takes the behaviour above.
