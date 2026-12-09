---
shaping: true
feature: "[[rust-playback]]"
status: breadboarded
---

# Rust playback — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Demo screen | `example/` and `example-expo/` on a simulator or emulator |
| P2 | Maintainer terminal | Measurements, test results, test origin log |
| P3 | Library (JavaScript) | `CacheManagerProvider`, `CacheManager`, list prefetch |
| P4 | Native bridge | The TurboModule on iOS and Android |
| P5 | Rust core | Server, playlists, segments, downloads |
| P6 | Test origin | Local server on the Mac with fixed videos |
| P7 | Repository documents | Report |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player (existing) | → N10 (option on), existing proxy (off) | — |
| U2 | P1 | Readiness indicator `ready :<port>` (existing) | — | — |
| U3 | P1 | "Rust playback" switch (new); remounts the provider | → N1 | — |
| U4 | P1 | Source picker (new): MPEG-TS, master, fMP4, byte-range, MP4, bad certificate, public HTTPS stream | → N3 | — |
| U5 | P1 | Cache status line (new): playlist `MISS` or `STALE-FALLBACK` | — | — |
| U6 | P1 | "Prefetch", "Remove video", "Clear cache" buttons (new) | → N5, → N7 | — |
| U7 | P2 | Size added per processor type | → N30 | — |
| U8 | P2 | Test origin request log; origin mode: normal, slow, error, stopped | → N20 | — |
| U9 | P2 | Name fixtures and Release run results | → N31, → N32 | — |
| U10 | P7 | Report | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P3 | Provider option `rustPlayback` (new, default off). Core only when on and no `urlKeyExtractor` | → N2 | — |
| N2 | P3 | `enableBridgeServer` (changed): start the core or the existing server; random port, three tries | → N8, → S2 | state → U2 |
| N3 | P3 | `reverseProxyURL` (existing): same address form with the running port | — | → U1 |
| N4 | P3 | Core report listener (new): register playlist and segment, keep totals, mark downloads | → S2, → S3 | cache status → U5 |
| N5 | P3 | `removeCachedVideo`, `clearCache`, `didEvictHandler` (changed, so policy eviction too): wait for the core cancel, then delete the registered files and those the cancel names | → N8, → S1, → S2 | — |
| N6 | P3 | `disableBridgeServer` (changed): stop the core, save the registry | → N8, → S2 | state → U2 |
| N7 | P3 | List prefetch (changed): also downloads the `EXT-X-MAP` file, each address once; waits while the player downloads | → S1, → S2 | — |
| N8 | P4 | New TurboModule methods: start, stop, cancel; one report event. Rejects bad values, catches faults | → N10, → N16 | port or error → N2; reports → N4 |
| N10 | P5 | Server on `127.0.0.1`: GET and HEAD; origin parameter decoded once; 400 and 405 refusals | → N12, → N13 | answer → U1 |
| N11 | P5 | Cache key and file name, same result as JavaScript | — | → N12, → N13 |
| N12 | P5 | Playlist: fetch, store the origin text, rewrite when served, use the stored copy when the origin fails | → N15, → S1, → S5 | → U1; report → N8 |
| N13 | P5 | Segment: serve from disk (206 for a range, also cut from a whole file), else download | → N14, → S1 | → U1; report → N8 |
| N14 | P5 | Download: one per file name, send to player while writing, verify; rename only if the video was not cancelled | → N15, → S4, → S1 | report → N8 |
| N15 | P5 | Origin client with the platform certificate verifier; drops connection-specific headers | → N20 | status and bytes → N14, N12 |
| N16 | P5 | Cancel one video or all: stop downloads and block any later rename until its playlist is asked for again; answer with the files written for it in this run | → S4 | → N8 |
| N20 | P6 | Test origin (HTTP): MPEG-TS, master, fMP4, byte-range, MP4; slow and error modes; one HTTPS address with a bad certificate | — | log → U8 |
| N30 | P2 | Size measurement against the same app without the core | — | → U7 |
| N31 | P2 | Release runs of both apps (extends `scripts/acceptance/release-cells.sh`) | → N20 | → U9, U10 |
| N32 | P2 | One fixture file of addresses and file names, run by Jest and `cargo test` | → S6 | → U9 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P3 | Cache folder (existing names; core temporary files end `.core.part`) | N7, N12, N13 |
| S2 | P3 | Registry (existing), with segment totals | N2, N4, N5 |
| S3 | P3 | Download and generation marks (existing `pinGenerationGuard`) | eviction, N4, N7 |
| S4 | P5 | Downloads in progress, cancelled videos and files written per video | N14, N16 |
| S5 | P5 | Last playlist served, the owner of the next segments | N13 |
| S6 | P2 | Shared name fixtures | N32 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Demo screen"]
    U1["U1 player"]
    U3["U3 switch"]
    U5["U5 cache status"]
    U6["U6 prefetch, remove, clear"]
  end
  subgraph P3["P3: Library"]
    N1["N1 option"] --> N2["N2 start"]
    N4["N4 reports"]
    N5["N5 remove, evict"]
    N7["N7 prefetch"]
    S1[("S1 cache folder")]
    S2[("S2 registry")]
  end
  subgraph P4["P4: Native bridge"]
    N8["N8 start, stop, cancel, report"]
  end
  subgraph P5["P5: Rust core"]
    N10["N10 server"] --> N12["N12 playlist"]
    N10 --> N13["N13 segment"] --> N14["N14 download"]
    N14 --> N15["N15 origin client"]
    N12 --> N15
    N16["N16 cancel"]
  end
  subgraph P6["P6: Test origin"]
    N20["N20 origin"]
  end
  U3 --> N1
  U6 --> N5
  U6 --> N7
  U1 --> N10
  N2 --> N8
  N5 --> N8
  N8 --> N10
  N8 --> N16
  N8 -.-> N4
  N4 --> S2
  N4 -.-> U5
  N14 --> S1
  N7 --> S1
  N15 --> N20
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | Stop checks (week 1) | A1 | N8 (start), N10 (one pass-through request), N15, N20, N30, U4, U7, U8 | One request served by the core is fetched over HTTPS: a valid certificate is accepted and a bad one refused, inside the app; with that code linked, the size is within 3 MB |
| V2 | MPEG-TS plays through the core | A2, A3, A5 | U1, U2, U3, N1, N2, N3, N6, N10, N11, N12, N13, N14, N32, S4, S5, S6 | Switch on: master and media playlists play and seek; bytes arrive before a slow download ends; two requests for one segment fetch once; an origin error reaches the player and nothing is kept; with the switch off or a `urlKeyExtractor` set, the JavaScript proxy serves |
| V3 | Shared cache and offline | A3 | N11, N12, N13, S1, U8 | A video cached with the switch off plays with it on with no new request, and the reverse; origin stopped, it still plays |
| V4 | fMP4 and byte ranges | A3, A5 | N7, N13, N14, U4 | Both play and seek; a prefetched fMP4 starts offline |
| V5 | The library keeps its books | A4, A5 | N4, N5, N7, N8, N16, S2, S3, U5, U6 | Remove and clear leave nothing behind; eviction spares a running download; prefetch waits for playback |
| V6 | Lifecycle and faults | A2, A4 | N2, N6, N8, N10 | Background and foreground resume; POST gets 405; a forced fault gives an error, not a crash; a forced write failure still plays; logs show no full origin address |
| V7 | Proof | A6 | N30, N31, U7, U9, U10 | Release runs of both apps on both platforms; size measured again with the finished core and within 3 MB; the report |

V5 and V6 are week 4, V7 week 5. V2 to V4 are weeks 2 and 3.

## Build notes

- Branch `feat/rust-playback`, cut from `origin/main`. Not released.
- The test origin is reached at `127.0.0.1` on both platforms (`adb reverse` on the emulator), so the
  host apps need no new network exception. Pitch 3's blocking of loopback origins will need an
  allowance for it.
- Segment totals saved by JavaScript are handed to the core at start (N2); new ones return in reports.
- Two writers share the cache folder: the core and list prefetch. A JavaScript temporary file is
  `<name>.part`; the core's ends `.core.part`. The core removes its leftover ones at start, because
  JavaScript does not.
- Download marks reach JavaScript late, so eviction can pick a video the core has just started. The
  cancel guard (N16) is what keeps a removed video from coming back.
- The public HTTPS stream is the one both host apps already use; it only proves certificate acceptance
  and playback from a real origin.
- The core's downloads count as player activity for list prefetch, as JavaScript downloads do today.
- With no `cachePolicy` there is no registry; the core still serves, and nothing is deleted for being
  unregistered.
- If the core cannot start, the existing `failed` state applies and the player gets the origin address.
- The app is built without the core when the built Rust library is absent.
- Android runs of V1 to V7 happen on the maintainer's Android machine.
