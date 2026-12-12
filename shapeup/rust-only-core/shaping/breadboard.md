---
shaping: true
feature: "[[rust-only-core]]"
status: breadboarded
---

# Rust core as the default engine: breadboard

This is a library, so the user interface is the surface a developer touches: configuration, calls, handlers, and the screens of the two host apps that show the result.

## Places

| # | Place | Description |
|---|---|---|
| P1 | Developer's app code | Config, policy function, handlers, calls |
| P2 | Host app screen (both example apps) | Server state, live log, index list, action buttons |
| P3 | JS layer of the library | `ProxyCacheManager`, provider, poll loop |
| P4 | Native bridge (iOS, Android) | The `rust*` methods |
| P5 | Rust core | Server, key rules, index, eviction, prefetch, log |
| P6 | Disk and origin | Cache folder, index file, origin server |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|--------------|-----------|------------|
| U1 | P1 | `cache` config: byte limit, file limit, built-in policy, protect list | → N1 | — |
| U2 | P1 | `keyRules` config: JSON | → N1 | — |
| U3 | P1 | `prefetch` config: window, concurrency, run in background | → N1 | — |
| U4 | P1 | `logging` config: level, filter, ring size, eviction timeout | → N1 | — |
| U5 | P1 | Policy function `chooseVictims(candidates)` | — | → N5 |
| U6 | P1 | Handler `onAccessBatch(batch)` | — | — |
| U7 | P1 | Handler `onLog(event)` | — | — |
| U8 | P1 | Calls `remove`, `clear`, `dump`, `status`, `explainKey`, `prefetch` | → N8, N9, N16 | result |
| U9 | P2 | Server state and port | — | ← N2 |
| U10 | P2 | Live log list | — | ← N7 |
| U11 | P2 | Buttons: Prefetch, Clear, Dump, Explain key | → U8 | — |
| U12 | P2 | Index list (result of `dump`) | — | ← N9 |
| U13 | P2 | Switch "keep the JS thread busy", for part A11 | → N40 | — |
| U14 | P2 | Banner "core missing" | — | ← N32 |
| U15 | P1 | `legacyJsProxy` flag, deprecated | → N41 | — |
| U16 | P1 | Error `OPTION_REMOVED` for a removed option, pointing to the migration guide | — | ← N43 |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|--------------|-----------|------------|
| N1 | P3 | `configure(config)`: type guards, collects the configs | → N43, → N41, → N3 | config error |
| N2 | P3 | `startCore(config)`: starts the core, receives port and secret | → N10 | → U9 |
| N3 | P3 | Sends key rules and the other configs to the core | → N11 | — |
| N4 | P3 | Poll loop (500 ms) | → N12 | → N5, N6, N7 |
| N5 | P3 | Handles an eviction request: calls the policy, replies with the victims | → U5, → N13 | — |
| N6 | P3 | Hands access batches to the developer | → U6 | — |
| N7 | P3 | Hands log events to the developer | → U7 | → U10 |
| N8 | P3 | `explainKey(url)` | → N14 | result |
| N9 | P3 | `dump()` | → N15 | → U12 |
| N10 | P4 | `rustStart(config)` | → N20 | port, secret |
| N11 | P4 | `rustSetConfig(json)` | → N29, N30, N28 | — |
| N12 | P4 | `rustPoll()` | → N27 | reports, eviction requests, log |
| N13 | P4 | `rustEvictReply(id, victims)` | → N25 | — |
| N14 | P4 | `rustExplainKey(url)` | → N29 | key, rule |
| N15 | P4 | `rustIndexDump()` | → N22 | entries |
| N16 | P4 | `rustPrefetch`, `rustRemove`, `rustClear` | → N30, N22 | — |
| N20 | P5 | Handles an HLS or MP4 request: checks the secret, computes the key, looks up the index | → N31, N29, N21, N22 | content |
| N21 | P5 | Download: temporary file, check, rename | → N33, → N22 | — |
| N22 | P5 | Index: register, mark, remove, `dump`, incremental writes | → S1, → N23 | — |
| N23 | P5 | Over-limit check: creates an eviction request and starts the timeout | → S2, → N24 | — |
| N24 | P5 | Built-in policy, used when the timeout ends | → N26 | — |
| N25 | P5 | Applies the developer's victims after checking them against the candidates and the protect list | → N26 | — |
| N26 | P5 | Deletes files, emits `evicted` and `policy_fallback` | → N28, N22 | — |
| N27 | P5 | Counts accesses and gathers them into batches | → S3 | → N12 |
| N28 | P5 | Log ring buffer with a lost-events counter | → S4 | → N12 |
| N29 | P5 | Key rule engine for the JSON rules | — | key, rule |
| N30 | P5 | Prefetch scheduler: window, concurrency, background | → N21 | — |
| N31 | P5 | Secret check on every request | — | refuse or allow |
| N32 | P3 | Detects a missing core and returns `CORE_MISSING` | — | → U14 |
| N33 | P6 | Origin fetch over TLS, refuses private addresses, the revocation-list address included | — | data |
| N40 | P2 | Loop that keeps the JS thread busy, for part A11 | — | — |
| N41 | P3 | Chooses the owner: the core by default, the JS proxy when `legacyJsProxy` is set, with a deprecation warning | → N2, → N42, → N7 | — |
| N42 | P3 | Legacy JS proxy path (stays until part A8) | — | — |
| N43 | P3 | Rejects removed options (request delegate, key function, `onAccess` and `onEvict` that change a Map) | — | → U16 |

## Data Stores

| ID | Place | Store | Description |
|----|-------|-------|-------------|
| S1 | P6 | `rncv-core-index.json` | Index on disk, written incrementally |
| S2 | P5 | Pending eviction requests | `{id, candidates, deadline}` |
| S3 | P5 | Poll queue | Access batches, evictions, notices |
| S4 | P5 | Log ring buffer | With the lost-events counter |

## Wiring checks

- Every displayed U has a source: U9 ← N2, U10 ← N7, U12 ← N9, U14 ← N32, U16 ← N43.
- Every N has a Wires Out or a Returns To; N42 is the legacy path and has neither by design until it is deleted.
- U5 is called by N5 and its return value is the victims; there is no separate navigation.
- S2, S3, S4 are read by N24, N12 and N12.

## Slicing

| # | Slice | Parts | Demo |
|---|-------|-------|------|
| V1 | Core serves HLS and MP4, secret on, clear error when missing | A1, A6 (secret), A7 (default, error) | Both host apps play an HLS and an MP4 through the core; removing the core shows the banner |
| V2 | Config object, key rules, `explainKey` | A3, A10 (keyRules) | Two URLs that differ only by a token share one entry; Explain key shows the rule |
| V3 | Event log with ring buffer | A9 | The log list shows each request; with the JS thread busy the lost-events counter rises |
| V4 | Index for every mode, migration, incremental writes, `clear`, `dump` | A5 | A seeded cache of 10,000 files clears in seconds; the Dump button lists entries; an old cache is read |
| V5 | Developer-controlled eviction through the poll, with the fallback event | A4 | With a small limit, the developer's policy picks victims; with the JS thread busy the fallback event appears |
| V6 | Batched access notices | A4b | Playing videos shows batches; with the JS thread busy the batches arrive as counts |
| V7 | Prefetch in the core | A2, A10 (prefetch) | The Prefetch button fills the cache and keeps going while the JS thread is busy |
| V8 | Performance with the JS thread busy | A11 | The script prints TTFB and prefetch speed, JS proxy against core, JS idle and busy |
| V9 | Close F1 and the BOM defect, opt-out flag, removed options, migration guide | A6 (F1, BOM), A7 (flag, `OPTION_REMOVED`) | `legacyJsProxy` brings the JS proxy back with a warning; a delegate gives `OPTION_REMOVED`; a BOM playlist plays; a private revocation-list address is refused |

Order: V1 first, V4 before V5 and V6, V3 before V5 (the fallback event is a log event), V2 and V7 after V1, V8 after V7, V9 last.
