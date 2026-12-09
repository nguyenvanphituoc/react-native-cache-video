---
shaping: true
feature: "[[rust-playback]]"
status: shaped
appetite: ~6 weeks
---

# Rust playback (Rust programme, pitch 2) — Shaping

> Sources: `shapeup/rust-proxy-foundation/` (programme sequence), `docs/baseline/rust-go-no-go.md`,
> code at `3e27fbf` (0.5.3), the research note in `docs/planning/v1/`, and the programme's feature
> breakdown (source of the REQ numbers, kept outside the repository). The spike code is on branch
> `feat/rust-core-spike`.
> Shaped 2026-12-09.

## Problem Frame

When an app plays HLS through the library, every video byte goes through JavaScript. The player
waits for a whole segment to download before it gets the first byte, each segment passes through
JavaScript memory as base64 text, and a busy screen delays playback. How much this costs on a phone
has not been measured. The Rust core spike ended in a provisional go: a Rust core can serve a
prepared file to both platforms, but it has not downloaded, saved or rewritten anything.

## Appetite

~6 weeks, learning async Rust included. Week 1: the stop checks (size, certificate) and a local test
origin. Weeks 2-3: playback from the core. Week 4: connection to the library. Week 5: Release runs
and report. Week 6: slack.

## Decided at shaping

- Rust code lives on an integration branch cut from `main`, not released. Pitch 3 merges it.
- No physical phone is available: acceptance is on an iOS simulator and an Android emulator, and no
  performance figure is recorded.
- An app with its own `urlKeyExtractor` keeps today's JavaScript proxy.
- Rust playback is one provider option, off by default.
- fMP4 playlists and byte-range playlists are in scope.
- List prefetch also downloads the fMP4 initialisation file (`EXT-X-MAP`), and downloads a file shared
  by several byte-range lines once, with the option on or off.

## Requirements

"With it on" below means the provider option for Rust playback.

- R0: The app grows by at most 3 MB per processor type with the download stack included. (go criterion)
- R1: With it on, HLS plays and seeks in both host apps with no other code change: master and media
  playlists, MPEG-TS and fMP4 (`EXT-X-MAP`) segments, and `EXT-X-BYTERANGE` playlists. Playlists are
  rewritten when served, the proxy address keeps its form, and each answer has a content type the
  player accepts. (REQ-012, REQ-015, REQ-027)
  No video byte passes through JavaScript; the bridge carries control and events only.
  (REQ-004, REQ-005, REQ-019)
- R2: For a segment not yet cached, the player receives bytes before the download has finished. (REQ-006)
- R3: Only a complete file from a successful answer is kept. An origin error reaches the player with
  its status. A write failure does not stop playback. Files are named from cache keys and stay in the
  cache folder. (REQ-007, REQ-037, REQ-039, REQ-045)
- R4: Two requests for one segment at the same time cause one origin download. (REQ-008)
- R5: A byte-range request gets 206 with `Content-Range`, from the origin, and from the cache when the
  total size is known. A partial answer is never kept as a whole file. (REQ-010)
- R6: Videos cached by 0.5.3 play without a new download, and videos cached with it on stay usable
  with it off. (REQ-016)
- R7: With the origin unreachable, a video already played or prefetched plays, fMP4 included, as far
  as its files are cached. (REQ-038)
- R8: Eviction, remove, clear, cache status, server state and list prefetch behave as today. A video
  being downloaded is not evicted, and a removed one does not come back. A pre-cached MP4 plays from
  the cache. (REQ-020, REQ-040, REQ-041, REQ-042)
- R9: The server starts on a random port, tries three times and reports the port. After background
  and foreground, playback resumes. No request is left without an answer.
  (REQ-013, REQ-017, REQ-018)
- R10: With it off, or with a `urlKeyExtractor`, the library behaves as 0.5.3, apart from the two
  prefetch changes named above. (REQ-014)
- R11: A bad origin certificate is refused inside the app on both platforms.
- R12: The server listens on the phone only, passes no connection-specific header to the origin, and
  answers methods other than GET and HEAD with 405. (REQ-011, REQ-025, REQ-044)
- R13: A fault inside the core, or a bad value from JavaScript, ends in an error and not an app crash.
  Logs carry no full origin address. (REQ-026, REQ-028)

## Stop rules

Either one ends the build and returns the pitch to the betting table:

- R0 fails at the end of week 1.
- R11 fails and cannot be fixed with the platform certificate verifier.

## Rabbit Holes

- RH1: Cache file names must match JavaScript exactly. The hash runs over UTF-16 code units with
  32-bit overflow, the address is percent-decoded before parsing, and query parameters are ordered
  with `localeCompare`, which is not byte order (`src/Utils/cacheKeyPolicy.ts`,
  `src/Utils/pathPrimitives.ts`). One shared fixture file is run by both Jest and `cargo test`. A
  configured `denylistParams` list is passed to the core.
- RH2: Only `bytes=a-b` has its own cache name. `bytes=a-` falls on the whole-file name. From reading
  `src/Utils/util.ts` and `src/Libs/verifiedWrite.ts` (not reproduced), 0.5.3 can keep such a partial
  answer as the whole file. The core must not.
- RH3: A segment address does not name its playlist; today it belongs to the last playlist served.
  Keep that rule and the address form. No owner parameter.
- RH4: The index stays in JavaScript while the core writes files. The core reports each write and
  download; JavaScript tells it to cancel before it removes a video. List prefetch keeps writing the
  same files. Reports can be late or lost if the app is killed; registering on a cache hit repairs
  this, as today. No shared lock or shared database.
- RH5: Totals for ranged cache hits are saved in the JavaScript index. Where none is known, answering
  200 as today is acceptable.
- RH6: `BridgeServer` is public API. The current native servers stay; the core is a second server.
- RH7: The core's own download client does not use the app's network interceptors, system proxy,
  certificate pinning or cookies. Stated for the option; no native client here.
- RH8: Spike code is a reference, not a base: the certificate request delayed local playback, held
  connections had no limit, and `cargo fmt --check` failed.
- RH9: The certificate verifier's Android repository is declared only by `example/`; `example-expo/`
  likely does not build until the library or its config plugin declares it.
- RH10: Today's playlist rewrite can take too much of a line with several quoted attributes. Rewrite
  the address attribute only.
- RH11: Simulator or emulator timings read as phone numbers — none is recorded.
- RH12: Byte-range playlists ask for many ranges of one address, and each needs its own cache name.
  The JavaScript proxy labels every segment `video/MP2T`, and a cached file records no type. Whether
  0.5.3 plays fMP4 or byte-range playlists was not checked.
- RH13: A Rust fault ends the host app unless it is caught at the native boundary and in server tasks;
  building with `panic = "abort"` rules out catching it.

## No-goes

- A secret per start, blocking of private or loopback origins, and size, connection and time limits
  (pitch 3). Today's refusals stay: bad origin or underivable key 400.
- Prebuilt binaries, publishing to npm, the security test and the comparison with the baseline (pitch 3).
- Cache index and eviction in Rust (pitch 4).
- MP4 through the proxy, prefetch in the core, network recovery, a native network client (pitch 5).
- Live or encrypted HLS and background audio.
- A setting for what happens when the player disconnects: the download always finishes, as today.
- Removing or changing the JavaScript proxy.

## Selected Shape — Opt-in Rust data plane, index stays in JavaScript

Rationale: it moves the bytes out of JavaScript while eviction, custom policies and prefetch keep
working unchanged. Rejected: the index in Rust now (pitch 4, does not fit 6 weeks); Rust serving only
cache hits while JavaScript downloads (fails R2); the core asking JavaScript for each file name (a
busy screen would delay the player again).

### Parts

The core carries no React Native type, so it can be reused (REQ-035).

- A1 Stop checks and test origin — the download stack is added and measured per processor type, a bad
  certificate is tried inside the app, and a local origin that can be slow, fail and count requests
  serves fixed playlists: MPEG-TS, fMP4 and byte-range.
- A2 Playlists — a loopback server with today's address form rewrites playlists at serve time and
  falls back to the stored copy.
- A3 Segments — download to a temporary file while serving, keep only a verified file, one download
  per segment, byte ranges, today's file names.
- A4 Control bridge — start, stop and configure; reports of writes and downloads; cancel on removal.
- A5 Library switch — the provider option, with the JavaScript proxy when it is off or a
  `urlKeyExtractor` is set; list prefetch gets the two changes.
- A6 Proof — Release runs of both host apps against the test origin, and a written report.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | At most 3 MB added | A1 | ⚠️ unproven until week 1; stop rule |
| R1 | HLS plays, bytes skip JavaScript | A2, A3, A5, A6 | ✅ simulator and emulator only |
| R2 | Bytes before download ends | A3 | ✅ |
| R3 | Only complete, successful files | A3 | ✅ |
| R4 | One download per segment | A3 | ✅ |
| R5 | Byte ranges | A3 | ✅ |
| R6 | Cache shared with 0.5.3 | A3, A4 | ✅ |
| R7 | Offline playback | A2, A3, A5 | ✅ |
| R8 | Cache behaviour unchanged | A4, A5 | ✅ |
| R9 | Background and foreground | A2, A4 | ✅ simulator and emulator only |
| R10 | Unchanged when off | A5 | ✅ |
| R11 | Bad certificate refused | A1 | ⚠️ never run in an app; stop rule |
| R12 | Loopback, headers, methods | A2, A3 | ✅ |
| R13 | Fault containment and logs | A2, A4 | ✅ |

## Other REQ numbers

- Shipped in 0.5.2: REQ-001 to REQ-003.
- Done by the spike: REQ-029. Tests, in A6 and RH1: REQ-031. Download client, see RH7: REQ-022.
- Pitch 3: REQ-023, REQ-024, REQ-030, REQ-036, REQ-046 to REQ-049, REQ-051.
- Pitch 4: REQ-021, REQ-043, REQ-050. Pitch 5: REQ-032 to REQ-034.
- No-go: REQ-009 (the download always finishes).

## Dependencies

- Android runs happen on the maintainer's Android machine; the iOS machine runs iOS only.
- Rust toolchain, NDK and Xcode on both machines.

## Open items (not blocking this pitch)

- The pitch 1 baseline reads `not measured`; it is needed by pitch 3 at the latest.
- The `example/` Android Release cell of `docs/baseline/rust-core-proof-release.md` is not accepted.
- The feature breakdown behind the REQ numbers is not in the repository; each requirement above states
  itself in full.

## Unknowns → Spike Needed?

None before building. The two open risks (R0, R11) are the first week of the build, with stop rules.
