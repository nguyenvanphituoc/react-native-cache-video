# Architecture

How the library is built and how a request travels: the Rust core, the JavaScript control side, the flows of the cache hook and of the prefetch.

**Supported architecture:** New Architecture only (React Native >= 0.76, bridgeless). The old bridge architecture is not supported; use v0.3.x on RN < 0.76. This is the single statement of it; `README.md` and `REVIEW.md` say the same (`LIBRARY-05`).

More diagrams (the control surface, the path from React Native to native code) are in [`architecture-diagrams.md`](architecture-diagrams.md).

## One engine, one configuration

There is one engine, the Rust core, and one configuration: the `CoreConfig` object given to
`<CacheManagerProvider config={...}>` or `cacheManager.configure(config)`. Every option is in
[`configuration.md`](configuration.md). An app that needs the behaviour of an earlier version stays on it:
`npm install --save-exact react-native-cache-video@0.8.1` (see the [migration guide](migration-rust-core.md)).

## How it works

```mermaid
flowchart LR
  P["Video player"] --> S["Rust server<br/>127.0.0.1, secret per start"]
  S --> C["File cache<br/>(index written atomically)"]
  S -->|"one request at a time"| N["NSURLSession / OkHttp<br/>of the app"]
  N --> O["CDN / origin"]
  M["CacheManager (JS)<br/>configure, poll every 500 ms"] -.->|"control only"| S
  D["Your policy<br/>chooseVictims, keyRules, onLog"] --> M
```

JavaScript is **not** on the data path: no video byte and no download passes through it. It configures the
core and polls it every 500 ms; the core never calls JavaScript, so anything it has to say (an eviction
question, log events, access counts) is in the answer to a poll.

## The three tiers

| Tier | Files | Does |
|---|---|---|
| 1. Presentation and integration | `src/index.tsx`, `src/Hooks/`, `plugin/` | provider, hooks, Expo config plugin |
| 2. Control plane and bridge | `src/ProxyCacheManager.ts`, `src/CacheManagerParts/`, `src/Libs/`, `ios/`, `android/` | checks the configuration, starts and stops the server, polls, hands addresses to the core |
| 3. Engine | `rust/` | the server, downloads, the cache and its index, prefetch, origin security |

## The core's layout

The core is one crate. Every file but `lib.rs` is in one of four folders, and dependencies point one way;
`node scripts/lint/rust-mvc.mjs` fails otherwise.

```mermaid
flowchart LR
  F["rust/src/ffi<br/>C interface (iOS), JNI (Android)"] --> C["rust/src/controller<br/>HTTP requests, app calls"]
  C --> V["rust/src/view<br/>HTTP answers, playlists, JSON"]
  C --> M["rust/src/model<br/>downloads, index, prefetch,<br/>keys, origin policy and guard,<br/>transport port"]
  V --> M
```

The model knows no view, controller or foreign interface; the view knows no controller.

## The network

The core makes no connection to an origin on a phone. The model has a port, `Transport`: one request (method,
URL, headers) gives a status, headers and a body read at the caller's pace, and dropping it cancels. The core
keeps the policy above it: which address may be asked, the private-origin check, headers by host, redirects and
the credentials dropped at them, limits and decoding.

| Where | Transport | Backpressure |
|---|---|---|
| iOS | `ios/RNCVOriginSession.mm`, `NSURLSession` | the queue of the session's callbacks waits; a session carries one request at a time |
| Android | `android/.../OriginTransport.kt`, OkHttp from `OkHttpClientProvider` | the request's thread stops reading |
| tests on a development machine | `rust/src/model/origin/direct.rs`, reqwest; not in a phone build | the body is read when asked for |

The platform is told to pause when 1 MiB of one body waits in the core, and to go on at 256 KiB.

## Downloads

- A download is written to disk as it arrives (a `.core.part` file) and renamed when it is complete, so memory
  does not grow with the size of the file.
- One download serves every reader of the same file, and a byte range is answered while the file is still
  downloading.
- A download that fails or is cut short leaves no file that is later served. A part file left by a killed app is
  removed at the next start.
- One file is at most 2 GiB and one playlist at most 8 MiB.

## Eviction: the core asks, you decide, with a deadline

```mermaid
sequenceDiagram
  participant Core as Rust core
  participant JS as CacheManager (JS)
  participant Dev as your chooseVictims
  Note over Core: cache is over maxVideos / maxBytes
  JS->>Core: poll (every 500 ms)
  Core-->>JS: eviction request (candidates, protected)
  JS->>Dev: chooseVictims(candidates, request)
  alt answered within evictionTimeoutMs
    Dev-->>JS: keys to drop
    JS->>Core: the answer
    Core->>Core: delete, log "eviction"
  else JavaScript is busy
    Core->>Core: built-in policy, log "policy_fallback"
  end
```

The core enforces the limit itself, so a busy JavaScript thread does not delay it. Videos in `cache.protect`, just read or added, in use or
downloading are never offered to your function.

## Flow diagrams

What the video hook does:

```mermaid
graph TD
    A[Video URL] --> B{a provider above?}
    B -->|No| O[play the origin, warn PROVIDER_MISSING]
    B -->|Yes| K{.m3u8, .mp4, .m4v, .mov,<br/>.webm, .avi or .wmv?}
    K -->|No| U[play the origin, UNSUPPORTED_URL]
    K -->|Yes| W[wait for the server, at most 2 s]
    W --> R{server ready?}
    R -->|No| F[play the origin, warn why]
    R -->|Yes| H{HLS?}
    H -->|Yes| P[play the loopback address]
    H -->|No| G{cached?}
    G -->|Yes| L[play the file]
    G -->|No| D[play the origin, the core fetches it]
```

Sliding-window prefetch:

```mermaid
graph LR
    V[Visible index] --> W["setActiveWindow(urls, index, opts)"]
    W --> S["addresses, nearest first"]
    S --> C["core: keeps prefetch.window of them"]
    C --> IN["HLS: playlist, map, first N segments<br/>MP4: the file"]
    C --> OUT["what left the window: cancelled,<br/>unless a player is reading it"]
    Y["a player is downloading"] -.->|"no new prefetch file starts"| C
```

## Where it was run

Release builds of both example apps, on an iOS simulator and an Android emulator. The oldest supported systems
(iOS 15.1, Android API 24) and real phones were not run with this version.
