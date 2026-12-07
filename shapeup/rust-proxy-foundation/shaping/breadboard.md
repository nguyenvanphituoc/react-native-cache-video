---
shaping: true
feature: "[[rust-proxy-foundation]]"
status: breadboarded
---

# Safe proxy and proof — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Example app | Plays video through the library; hosts the timing check |
| P2 | Native proxy server | `android/…/cachevideo`, `ios/CacheVideoHttpProxy.mm` |
| P3 | Library JavaScript | `src/` |
| P4 | Another device | Same Wi-Fi as the phone |
| P5 | Spike (side branch) | Rust core, bridge, build scripts |
| P6 | Repository documents | Release notes and reports |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player (existing) | → N3, → N13 | — |
| U2 | P1 | Readiness indicator (existing) | — | — |
| U3 | P1 | "Run timing" button (new) | → N9 | — |
| U4 | P1 | Times and cache hit/miss readout (new) | — | — |
| U5 | P4 | Request to the phone's address | → N1, → N2 (refused) | — |
| U6 | P6 | Release notes | — | — |
| U7 | P6 | Baseline report | — | — |
| U8 | P5 | "Play from Rust core" button | → N11 | — |
| U9 | P5 | Start time and certificate result readout | — | — |
| U10 | P6 | Go/no-go report | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P2 | Android `CacheVideoHttpProxyModule.start` → `Server` bound to `127.0.0.1` | → N3 | start promise → U2 |
| N2 | P2 | iOS `start`: `GCDWebServerOption_BindToLocalhost`, no Bonjour name | → N3 | start promise → U2 |
| N3 | P2 | Request intake. Android `Server.serve`: `GET` and `HEAD` forwarded as `GET`, others 405 at once, one waiter per request. iOS: handlers unchanged | → S1, → N6 | — |
| N4 | P2 | `respond()` releases the waiter for its request | → S1 | → U1 |
| N5 | P2 | `stop()` answers every waiter (both platforms) | → S1 | → U1 |
| N6 | P3 | `BridgeServer` dispatcher (`src/Libs/httpProxy.ts`): no matching handler → 405; otherwise the handler runs | → N8, → N4 | — |
| N7 | P3 | `normalizeCacheKey` (`src/Utils/cacheKeyPolicy.ts`): file name never a raw address; unsafe custom output hashed; registry key unchanged | → S2 | file path → N8 |
| N8 | P3 | `addRequestHandlers` (`src/ProxyCacheManager.ts`): failed key derivation → 400 | → N7, → N4 | — |
| N9 | P1 | Timing check: request a proxied address and record the time | → N3, → S4 | → U4 |
| N10 | P3 | `RNCV_CACHE_STATUS` event (existing) | → S4 | → U4 |
| N11 | P5 | Spike method on the TurboModule (branch only); places the sample in app storage | → S3, → N12 | — |
| N12 | P5 | Rust start through JNI (Android) and C interface (iOS) | → N13, → N14 | port and start time → U1, U9 |
| N13 | P5 | Rust server on `127.0.0.1`, byte ranges, reads the sample folder | → S3 | → U1 |
| N14 | P5 | One HTTPS request using the platform certificate verifier | — | → U9 |
| N15 | P5 | Build scripts: Android libraries with 16 KB pages, iOS framework | — | sizes → U10 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P2 | Pending request waiters | N4, N5 |
| S2 | P3 | Cache folder | N8 |
| S3 | P5 | Prepared sample folder (HLS with relative addresses, one MP4) | N13 |
| S4 | P1 | Timing and cache status results | U4 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P4["P4: Another device"]
    U5["U5 request"]
  end
  subgraph P1["P1: Example app"]
    U1["U1 player"]
    U3["U3 run timing"] --> N9["N9 timing check"]
    N9 -.-> U4["U4 readout"]
  end
  subgraph P2["P2: Native proxy server"]
    N1["N1/N2 local-only start"] --> N3["N3 intake"]
    N4["N4 respond"]
    N5["N5 stop"]
  end
  subgraph P3["P3: Library JavaScript"]
    N6["N6 dispatcher"] --> N8["N8 handler"] --> N7["N7 file names"]
    N10["N10 cache status"]
  end
  subgraph P5["P5: Spike branch"]
    U8["U8 play from Rust"] --> N11["N11 bridge method"] --> N12["N12 Rust start"] --> N13["N13 Rust server"]
    N12 --> N14["N14 certificate check"]
    N14 -.-> U9["U9 readout"]
  end
  U5 -. refused .-> N1
  U1 --> N3
  U1 --> N13
  N9 --> N3
  N3 --> N6
  N6 --> N4
  N8 --> N4
  N4 -.-> U1
  N5 -.-> U1
  N10 -.-> U4
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | Local only | A1 | N1, N2, U1, U2, U5 | Another device cannot connect; video still plays; no Local Network prompt |
| V2 | Always answer | A2 | N3, N4, N5, N6, S1 | `HEAD`, `POST` and simultaneous requests all get answers; stopping releases waiting ones; an app's own `post` handler still works on iOS |
| V3 | Safe file names | A3 | N7, N8, S2 | A bad address gets 400; a custom key with a path separator stays inside the cache folder; a 0.5.1 cache still plays |
| V4 | Patch release | A4 | U6 | Example app upgraded from 0.5.1 plays its cached videos with no code change |
| V5 | Baseline | A5 | N9, N10, S4, U3, U4, U7 | Press "Run timing"; the report holds before and after numbers from both phones |
| V6 | Rust plays on Android | A6 | U8, N11, N12, N13, S3, N15 | The sample plays and seeks on the Android phone |
| V7 | Rust plays on iOS | A6 | N11, N12, N15 | The same on the iPhone |
| V8 | Spike measurements | A6 | N14, U9 | Certificate request result and start time on screen; sizes and 16 KB pages checked |
| V9 | Go/no-go | A7 | U10 | The report answers every item in R8 and recommends go or no-go |

## Build notes

- Order: V1 → V2 → V3 → V4, then V5 to V9. V5's "before" numbers run the same timing check against `b0067d0`.
- V1 and V2 edit the same native files, so they cannot be built at the same time.
- V6 to V8 stay on a side branch. `package.json` publishes `android/` and `ios/`, so merging them would ship the spike.
- Checks needing a second device or real phones (R0, R1, R6, R7, R8) are manual; simulator or unit tests do not prove them.
