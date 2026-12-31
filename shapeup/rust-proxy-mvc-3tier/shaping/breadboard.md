---
shaping: true
feature: "[[rust-proxy-mvc-3tier]]"
status: breadboarded
---

# Rust-only proxy — Breadboard

The library draws nothing. The Places are the two host app screens a person can watch, the developer's
code that configures the library, and the native core.

## Places

| # | Place | Description | States | Over it | First |
|---|-------|-------------|--------|---------|-------|
| P1 | Host app: single video | Demo screen of `example/` and `example-expo/` | server starting, ready, refused, failed; playing | system bars | the video and the server state |
| P2 | Host app: video list | Scrolling list that drives the sliding window | loading, playing, offline | system bars | the visible video |
| P3 | Developer code | Provider props, hooks and calls | configured, refused | | |
| P4 | Native core | Loopback server, downloads, index | | | |

## UI Affordances

| ID | Place | Affordance | Wires Out | Returns To |
|----|-------|------------|-----------|------------|
| U1 | P1 | Server state text | — | — |
| U2 | P1 | Video player | → N3 | — |
| U3 | P2 | List scroll | → N5 | — |
| U4 | P2 | Video player in the visible row | → N3 | — |

## Code Affordances

| ID | Description | Wires Out | Returns To |
|----|-------------|-----------|------------|
| N1 | Provider takes one configuration; refuses removed options with `OPTION_REMOVED` | → N2 | P3 |
| N2 | Server start, stop, secret and state poll | → S1 | U1 |
| N3 | Video hook turns an address into a playable one, waiting at most 2 s | → N4, → N6 | U2, U4 |
| N4 | Loopback request for playlist, segment or MP4 range | → N7 | U2, U4 |
| N5 | Set the prefetch window, nearest first | → N8 | — |
| N6 | Look up an address | → S2 | N3 |
| N7 | Disk-backed single-flight download with the key, header and private-host rules | → S1, → N9 | N4 |
| N8 | Prefetch scheduler: diff, cancel, yield to the player | → N7 | — |
| N9 | Cache index: register, evict, incremental write, read a 0.8.1 cache | → S2 | — |
| N10 | Remove by address, clear, status, dump, explain key | → N9 | P3 |
| N11 | Eviction request with a deadline and the built-in fallback | → N9 | P3 |

## Data Stores

| ID | Store | Description |
|----|-------|-------------|
| S1 | Cache files | Complete files and `.core.part` files in the cache folder |
| S2 | Cache index | `rncv-core-index.json` |

## Slicing

| # | Slice | Mechanism | Demo |
|---|-------|-----------|------|
| V1 | Baseline and checks | A1 | A pull request into `release/1.0` runs the core tests and fails on a broken one |
| V2 | Core restructure | A2 | All 41 existing core tests pass after the move |
| V3 | Disk download and index | A3 | A 600 MiB file downloads within the memory limit and answers ranges |
| V4 | Core features | A4 | Window, lookup, removal and security tests pass against a local origin |
| V5 | Bridge and hooks | A5 | Host apps play and prefetch with no JavaScript download |
| V6 | One configuration | A6 | A removed option is refused; import calls nothing native |
| V7 | Remove the JavaScript engine | A7 | Tests and type check pass without it |
| V8 | Remove the native servers | A7 | Four Release builds pass and the package holds no old server |
| V9 | Host apps, scripts, documents | A8 | Both apps play on iOS and Android following the README only |
