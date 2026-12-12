---
shaping: true
feature: "[[rust-only-core]]"
status: shaped
appetite: "~8.5 weeks"
---

# Rust core as the default engine, JS proxy retired in a later pitch

## Problem frame

The library serves cached video through a proxy written in JavaScript. An opt-in Rust core exists for HLS (pitches 2 to 4) and matches the JS proxy on time to first byte and JS heap on virtual devices, while using less peak memory (Android 151 to 114.3 MB, iOS 327 to 308.4 MB) and starting faster on Android (268 to 167 ms). Nothing measured so far shows the core is faster to play, and nothing shows what happens while the JS thread is busy, which is where a core outside JS should help most.

The JS proxy stays the default for MP4, for prefetch, for custom key functions and for custom policies. The developer who owns the app's caching strategy decides which videos are kept, how URLs map to cache keys, and how to find out why a video was or was not cached. Moving the engine into Rust must keep those decisions with the developer.

Goal: make the Rust core the engine for everyone by default, improve performance in a way that is measured, and keep the developer in charge of two things: the caching policy and debugging.

## Appetite

About 8.5 weeks. The parts below add up to 8.75 weeks; the difference is inside the error of the estimates. Removing the JS proxy code (part A8) is a later, small pitch after the default has been in use.

## Requirements

| # | Requirement |
|---|---|
| R1 | With default settings, HLS and MP4 played through the library are served by the Rust core on iOS and Android. |
| R2 | An MP4 is downloaded once, can be sought, and plays again offline. |
| R3 | Prefetch keeps running while the JS thread is busy, and is set by configuration. |
| R4 | The developer states key rules as JSON; `explainKey(url)` returns the key and the rule that produced it. |
| R5 | The developer's policy chooses which videos are evicted. The cache limit holds when JS is busy (a built-in policy decides after a timeout), and the developer is told when that happened. |
| R6 | The developer can receive access notices in batches. |
| R7 | The developer can see why: structured log events for each request, eviction, prefetch and clear, with signed query strings hidden. Events lost under load are counted. |
| R8 | The developer can list what the cache holds (`dump`) and read its status. |
| R9 | One config object covers cache limits, prefetch, key rules, logging and clear. |
| R10 | A cache written by the previous version still works after an upgrade. |
| R11 | Every user gets the per-start secret on the core server. A missing core gives a clear error. |
| R12 | Public calls and events stay, or are listed in a migration guide. Removed options (request delegate, key function, `onAccess` and `onEvict` that change a Map) are refused with a stable error code that points to the guide. |
| R13 | Performance is measured with the JS thread busy and idle, JS proxy against core, on virtual devices. Idle playback is not worse than the JS proxy. |
| R14 | A cache of 10,000 files starts and clears in seconds, not tens of seconds. |
| R15 | The Android revocation-list address check (open item F1 of the release pitch) is closed, and a playlist that starts with a byte order mark plays. |
| R16 | The JS proxy stays behind a deprecated opt-out flag that logs a warning. Its code is removed in a later pitch. |

## Rabbit holes

- RH1: JSON key rules that are too weak to replace real extractors, or too strong (an unbounded pattern can stall the core). Bound the pattern language.
- RH2: eviction answers come through the 500 ms poll. The timeout must be longer than the poll interval and is set after a measurement.
- RH3: MP4 range requests, sizes and partial files differ from HLS. A locally played MP4 is not yet counted as an access (known gap from pitch 4).
- RH4: reading caches the previous version wrote, including files the index does not list.
- RH5: log volume crossing the JS bridge. A ring buffer with a lost-events counter bounds it.
- RH6: both host apps on both platforms, Release builds, one device run at a time.
- RH7: the secret must work the same in the React Native CLI and Expo installations.

## No-goes

- Deleting the JS proxy code (part A8, a later pitch).
- A native network client in the core (A4 of the dropped extras pitch).
- ExoPlayer's own cache on Android. One Rust core serves both platforms.
- A push callback from the core into JS. Eviction and access notices use the existing poll.
- Measurements on real phones.
- Request interception by the developer. Observation through the log replaces the delegate.

## Shape

| Part | What | Weeks |
|---|---|---|
| A1 | MP4 served by the core: one download, seekable, offline replay | 1 |
| A2 | Prefetch inside the core, set by configuration | 1 |
| A3 | Key rules as JSON, plus `explainKey(url)` | 0.75 |
| A4 | Developer-controlled eviction through the poll: candidates and request id out, ordered victims back, configurable timeout, built-in policy after it, an event when the fallback ran | 1.25 |
| A4b | Batched access notices through the same poll; JS busy coalesces them into counts | 0.5 |
| A5 | Index for every mode, migration of the old cache, incremental writes, clean `clear`, `dump` | 1.25 |
| A6 | Close F1 and the BOM defect; per-start secret on by default | 0.5 |
| A7 | Core is the default; clear error when the core is missing; JS proxy behind a deprecated opt-out flag; removed options refused with a stable code; migration guide | 0.5 |
| A9 | Structured event log, ring buffer with a lost-events counter, signed query strings hidden | 1 |
| A10 | One config object for cache, prefetch, keyRules, logging and clear | 0.5 |
| A11 | Acceptance of performance with the JS thread busy and idle; reuses the comparison script of the release pitch | 0.5 |
| A8 | Delete the JS proxy code, major version | later pitch |

## Fit check

| Requirement | Part | Fit |
|---|---|---|
| R1 | A1, A7 | yes |
| R2 | A1 | yes |
| R3 | A2, A10 | yes |
| R4 | A3 | yes |
| R5 | A4, A10 | yes (see spike A4) |
| R6 | A4b | yes |
| R7 | A9 | yes |
| R8 | A5 | yes |
| R9 | A10 | yes |
| R10 | A5 | yes |
| R11 | A6, A7 | yes |
| R12 | A7 | yes |
| R13 | A11 | yes |
| R14 | A5 | yes |
| R15 | A6 | yes |
| R16 | A7 | yes |

## Spike

Part A4 depended on the core reaching JS. The core never calls JS today; JS polls every 500 ms. The 200 ms timeout first assumed would pass before JS looks. Decision: use the existing poll with a timeout of seconds, set after the first probe of A4 measures a round trip on both simulators. See `spike-A4.md`.

## Risks and assumptions

- The bounded JSON rule language has not been checked against how real apps use a key function. A key function that needs outside data cannot be expressed.
- Round-trip time of a poll while JS is busy is not measured. It is the first task of A4.
- A configuration that passes a removed option is refused at `configure` with a stable error code. This is an assumption chosen as the loudest, simplest behaviour; change it here if the PO prefers a warning and ignore.
- The part estimates add up to 8.75 weeks against an appetite of 8.5.
- Measurements so far come from virtual devices only. No real-device figure exists.
- A cache that the previous version wrote with files the index does not list is carried: they leave only by the size limit, `remove` or `clear` (known from pitch 4).
