---
shaping: true
feature: "[[rust-proxy-mvc-3tier]]"
status: shaped
appetite: ~6 weeks
---

# Rust-only proxy (Rust MVC and 3-tier plugin) — Shaping

Detailed source: [the plan](../../../docs/planning/rust-proxy-mvc-3tier-plan.md). This pitch bets its
phases P0 to P8. Where this file and the plan differ, this file wins; section "Findings against the code"
lists each difference.

## Problem Frame

An app developer who caches video with this library gets different behaviour depending on which of three
engines handles a request. Sliding-window prefetch, pre-cache, MP4 caching and removal still run in
JavaScript, so they ignore the configured request headers and key rules and skip the private-host check;
removal can report success and delete nothing. Downloading a large MP4 holds the whole file in memory and
can end the app. A large cache takes tens of seconds to open or clear. Success: one engine handles every
request with the same rules on iOS and Android, memory stays flat whatever the file size, and the public
surface has one configuration.

## Appetite

~6 weeks. Set by the PO. Over budget, scope is cut from the end of the slice list and the cut is recorded;
the time is not extended.

## Requirements

R0: A change that breaks a test or formatting of the native core fails continuous integration, on pull
requests into the release branch as well as into the default branch.
R1: The behaviour of version 0.8.1 before the change is recorded: a cache written by 0.8.1 is kept as a
fixture, and the performance figures it is compared against are written down.
R2: The native core is separated into domain, presentation-of-responses and request-handling parts with
one-way dependencies, and behaves as before; all existing core tests pass.
R3: Every source file stays within the repository's line limit.
R4: Downloading a 600 MiB MP4 raises memory by at most 64 MiB; one download serves every reader of the
same file; byte ranges are answered while it downloads; a failed or interrupted download leaves no
half file that is later served.
R5: Opening and clearing a cache of 10,000 files each take under 5 seconds.
R6: Prefetch keeps the sliding window in the native core: the first N segments (default 3), cancelled
when a video leaves the window unless the player is reading it, and yielding to the player.
R7: A developer can ask whether an address is cached and can remove a video by address, and the answer
uses the same key as playback under every key rule.
R8: Playback, prefetch, pre-cache, lookup and removal all send the same configured headers and refuse
private hosts, except exact hosts the developer allows; every redirect is checked again.
R9: `.m3u8`, `.mp4`, `.m4v` and `.mov` are cached; any other address plays from the origin with a stated
reason.
R10: No video byte and no download passes through JavaScript.
R11: Hooks and public calls keep their names and work through the native core; a video hook waits at most
2 seconds for the server, then plays the origin.
R12: One configuration shape; a removed option is refused with `OPTION_REMOVED`; without a provider the
origin address is used and one warning is raised; importing the package calls nothing native.
R13: The JavaScript proxy and its storage, policy and prefetch code are gone; every removed test names
its replacement.
R14: The two old native servers and the native methods that no longer have a caller are gone, on both
platforms, and the packed package contains none of them.
R15: A cache written by 0.8.1 is still served after the upgrade.
R16: Both host apps build in Release and play, prefetch and relaunch offline on iOS and on Android.
R17: The README, architecture and migration documents describe what was built, including how to stay on
0.8.1.

## Rabbit Holes

- RH1: disk-backed download changes the path both HLS and MP4 use. Keep it its own slice with the whole
  core test suite run before and after.
- RH2: moving core files can change behaviour silently. The restructure slice moves code only; a behaviour
  change belongs to a later slice.
- RH3: there is no fallback engine after the JavaScript proxy is removed. Removal comes after every caller
  has moved.
- RH4: deleting old tests can drop behaviour. Each deletion needs a mapping to a replacement test.
- RH5: `mp4` address playback without the JavaScript path: seeking far into an uncached file waits. Do not
  try to solve it here.
- RH6: host apps resolve different React Native versions from separate `node_modules`. Do not repair the
  workspace layout in this pitch.
- RH7: Release builds run in parallel overload this machine. Run device checks one at a time.
- RH8: CocoaPods and the XCFramework build need a UTF-8 locale and `~/.cargo/bin` on the path.

## No-goes

- Publishing to npm, creating a tag, or merging into `main`.
- The release gate (phase P9) as a whole, including real Android phones, iOS 15.1 and Android API 24
  (not available here; issues #47 and #48). Raising a minimum OS version is not decided here.
- Instant far seek on an uncached MP4, separate audio rendition prefetch, background downloading,
  encryption of cached files.
- Splitting the core into several crates.
- `.webm`, `.avi`, `.wmv` caching.

## Selected Shape — Phased replacement in place

Rationale: the existing core and its tests are the reference while code moves. Restructure first so every
new behaviour is written in its final place; remove old code last so each step can be reverted. Rejected:
removing the old engine first (no reference behaviour left to compare against); splitting into several
crates (the PO chose one crate to keep the build pipeline light).

### Parts

A1: Baseline and checks — recorded 0.8.1 fixture and figures, continuous integration for the core.
A2: Core restructured into model, view, controller and a thin foreign-function adapter, one crate.
A3: Disk-backed tailing download and incremental index writes.
A4: Core features: prefetch window, lookup, removal, `.mov`, signing parameters, allowed private hosts.
A5: Thin bridge and hooks moved to the core.
A6: Public surface reduced to one configuration.
A7: Old JavaScript engine and old native servers removed.
A8: Host apps, scripts and documents updated.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | Core breakage fails CI | A1 | ✅ |
| R1 | 0.8.1 recorded | A1 | ✅ |
| R2 | Core restructured, same behaviour | A2 | ✅ |
| R3 | Line limit | A2 | ✅ |
| R4 | Flat memory download | A3 | ✅ |
| R5 | 10,000 files | A3 | ✅ |
| R6 | Native prefetch window | A4 | ✅ |
| R7 | Lookup and removal | A4, A5 | ✅ |
| R8 | One rule set for every request | A4, A5 | ✅ |
| R9 | Supported formats | A4, A5 | ✅ |
| R10 | No byte through JavaScript | A5, A7 | ✅ |
| R11 | Same hook names, 2 s wait | A5 | ✅ |
| R12 | One configuration | A6 | ✅ |
| R13 | JavaScript engine removed | A7 | ✅ |
| R14 | Native servers removed | A7 | ✅ |
| R15 | Upgrade keeps cache | A1, A2 | ✅ |
| R16 | Host apps on both platforms | A8 | ✅ |
| R17 | Documents | A8 | ✅ |

## Findings against the code (2026-12-31)

- F1: `.github/workflows/ci.yml` runs only for `main`, so a pull request into `release/1.0` gets no check,
  and no job runs the Rust tests. A1 covers both.
- F2: the plan counts 18 legacy native methods; its own list in
  `src/NativeCacheVideoHttpProxy.ts` comes to 19 (`start`, `stop`, `respond`, `downloadToFile`,
  `cancelDownload`; eight `fs*` other than `fsDirs`; `rustStart`, `rustCancel`, `rustSaveTotals`,
  `rustIndexRegister`, `rustIndexMark`, `rustIndexRelease`). The rule is "no caller left", not the count.
- F3: `scripts/lint/max-lines-baseline.json` is empty, so no file may pass 300 counted lines.
- F4: `rust/tests/` holds 41 test files, as the plan says.
- F5: no Android phone, iOS 15.1 runtime or API 24 image exists on this machine. Simulators 26.5 and
  27.0, emulators `Pixel_6_Pro` and `RNCV_Root_API_36`, and one iPhone are present.

## Delivery

Work goes on a branch from `release/1.0` and is offered as a pull request into `release/1.0`. The PO
merges.

## Unknowns → Spike Needed?

None blocks the plan. The performance targets of R4 and R5 are proved by the tests written with A3.
