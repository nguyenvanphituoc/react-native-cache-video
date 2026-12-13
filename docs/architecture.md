# Architecture

How the library is built and how a request travels: the Rust core, the JavaScript control side, the flows of the cache hook and of the prefetch, and the deprecated legacy modes.

**Supported architecture:** New Architecture only (React Native >= 0.76, bridgeless). The old bridge architecture is not supported; use v0.3.x on RN < 0.76. This is the single statement of it; `README.md` and `REVIEW.md` say the same (`LIBRARY-05`).

More diagrams (two engines, the control surface, the path from React Native to native code) are in [`architecture-diagrams.md`](architecture-diagrams.md).

## How it works


```mermaid
flowchart LR
  P["Video player"] --> S["Rust server<br/>127.0.0.1, secret per start"]
  S --> C["File cache<br/>(index written atomically)"]
  S --> O["CDN / origin"]
  M["CacheManager (JS)<br/>configure, poll every 500 ms"] -.->|"control only"| S
  D["Your policy<br/>chooseVictims, keyRules, onLog"] --> M
```

JavaScript is **not** on the data path. It configures the core and polls it every 500 ms; the core never calls
JavaScript, so anything it has to say (an eviction question, log events, access counts) is in the answer to
a poll. More diagrams are in [`architecture-diagrams.md`](architecture-diagrams.md).

**Which engine runs**

```mermaid
flowchart TD
  P["CacheManagerProvider"] --> Q{"config given?"}
  Q -->|"no"| R{"rustPlayback set?"}
  R -->|"no"| CORE["Rust core, configure({})"]
  R -->|"yes"| OLD["Older rustPlayback behaviour<br/>(Legacy modes)"]
  Q -->|"yes"| L{"legacyJsProxy: true?"}
  L -->|"no"| CORE
  L -->|"yes"| JS["JavaScript proxy (deprecated)"]
```

**Eviction: the core asks, you decide, with a deadline**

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


What the cache hook does:

```mermaid
graph TD
    A[CDN Video URL] --> B{valid url?}
    B -->|No| L[End: clear video session]
    B -->|Yes| K[Derive cache key: host + path + non-signing query]
    K --> C{Is hls url?}
    C -->|Yes| D[convert to local proxy url]
    D --> E[End: play via reverse proxy]
    C -->|No| F[Get cached file]
    F --> G{file existed?}
    G -->|Yes| H[End: play from file system]
    G -->|No| I[End: play via CDN]
    I --> J[caching video to file system]
```

Sliding-window pre-caching:

```mermaid
graph LR
    V[Visible index] --> W[setActiveWindow urls, index, opts]
    W --> S[Distance-sorted diff]
    S --> IN[Entering window: warm]
    S --> OUT[Leaving window: cancel in-flight]
    IN --> P{HLS?}
    P -->|Yes| PL[Fetch playlist + first N segments]
    P -->|No| MP[Verified-write the media file]
    PL --> R[Register under owner: bytes + segmentPaths]
    MP --> R
```

How the **JavaScript proxy** (`legacyJsProxy`) works. With the Rust core the same exchange happens inside the core, and
JavaScript sees none of it:

```mermaid
sequenceDiagram
    participant VP as Video-Player
    participant RPS as Reverse-Proxy-Server
    participant CDN
    VP->>RPS: Request http://localhost/example.m3u8?__hls_origin_url=https://domain...
    RPS->>CDN: https://domain/example.m3u8
    Note over RPS,CDN: EXTM3U<br/>EXT-X-TARGETDURATION:10<br/>EXT-X-VERSION:3<br/>EXT-X-MEDIA-SEQUENCE:0<br/>EXT-X-PLAYLIST-TYPE:VOD<br/>EXTINF:10,<br/>segment0.ts<br/>EXTINF:10,<br/>segment1.ts<br/>EXT-X-ENDLIST
    CDN->>RPS: send playlist to server
    RPS->>VP: Send playlist to player
    VP->>RPS: request http://localhost/segment0.ts?__hls_origin_url=https://domain...
    RPS->>CDN: https://domain/segment0.ts
    CDN->>RPS: segment0.ts
    RPS->>VP:  segment0.ts
    RPS->>RPS: caching segment0.ts

    VP->>RPS: http://localhost/segment0.ts?__hls_origin_url=https://domain...
    RPS->>VP: cached segment0.ts
```


## Legacy modes (deprecated)


Two older ways to run exist for apps that have not migrated. Neither is the default, and both are expected to
go in a later version.

- **`config={{ legacyJsProxy: true }}`**: the JavaScript proxy, with `delegate`, `urlKeyExtractor`, `onAccess`
  and `onEvict` as before. It has no secret and no authentication.
- **`rustPlayback` given explicitly** (`<CacheManagerProvider rustPlayback cachePolicy={policy}>`): keeps its
  older behaviour, described below. A provider with neither `config` nor `rustPlayback` runs the core
  described above.

### The cache index of the explicit `rustPlayback` mode

**The cache index of the Rust core covers one of four modes.** The core keeps the one record of what
is cached, and evicts, only with `rustPlayback` on, no `urlKeyExtractor` and one of the built-in
policies (`FreePolicy`, `LFUPolicy`, `LFUSizePolicy`). The other three modes keep the JavaScript
registry, with today's failure modes: the default proxy (`rustPlayback` off), a custom
`MemoryCachePolicyInterface` or `MemoryCacheDelegate`, and `rustPlayback` on with a `urlKeyExtractor`.
In those three the registry is written only when the server stops, so a crash loses it, and eviction
waits while JavaScript is busy. The core never writes the old registry file (`react-native-cache-video`
in the cache folder): it is left untouched, so turning the option off again gives the JavaScript
registry as it was, reconciled with the files on disk.

In the index mode (and only there):

- The core writes the index atomically (a temporary file, then a rename), so a process killed in the
  middle of a download leaves no half-written index; the next start removes the part file and lists
  the files that are on disk.
- The count limit of `LFUPolicy` and the size limit of `LFUSizePolicy` are applied by the core, also
  while JavaScript is busy or paused. A video that is being played or downloaded is not evicted; it is
  evicted once it is free if the cache is still over its limit.
- The first start carries the old JavaScript registry over once, with the byte-range totals, so no
  cached video is downloaded again. The old file is not read a second time, so a video you removed
  does not come back.
- MP4 and prefetch files that JavaScript downloads are registered with the index after a verified
  write and are evicted with the rest.
- If the core cannot start the index (a cache folder that cannot be written), that start uses the
  JavaScript registry and says so; there are never two evictors. Which owner a start chose is sent as
  the `RNCV_CACHE_INDEX_NOTICE` event (`{code: 'index-mode', detail: 'core-index' | 'js-registry'}`).
- `removeCachedVideo` and `clearCache` reject with `error.code` `CACHE_INDEX_UNAVAILABLE` while the
  index is stopped (the server is stopped, for example in the background); they never wipe the folder.

**Known gaps of the index mode:**

- An MP4 that your app plays straight from its local path (`getCachedFileAsync`) is not counted as an
  access, because the core cannot tell. HLS and everything the core serves is counted.
- `getCachedFile()` returns `undefined` in the index mode, because there is no JavaScript registry to
  ask; `getCachedFileAsync()` answers from the disk as before.
- No proxy emits the `HIT` status today (`CacheStatus` names it); `MISS` and `STALE-FALLBACK` are
  emitted as before.
- Loose files (cached files no index lists, adopted at start: a lost or damaged index, or files the default
  proxy wrote while the option was off) are never counted or evicted by an `LFUPolicy` count; only a size
  limit, `removeCachedVideo` or `clearCache` removes them, and a size limit can still delete a loose playlist
  or segment on its own.
- The index is rewritten on every registration and the folder is listed each time, so its work grows with
  the square of the number of files: about 1000 files took 0.4 s in total, 4000 files 4.6 s, 10000 files
  26 s (a start that lowers the limit from 4000 entries to 100 took 14.8 s). Keep a cache to a few
  thousand files.
- `clearCache` leaves a file the index does not list (a 0-byte file, a `.part` file, an unregistered file),
  and the unregistered one is adopted as loose at the next start. A video URL that ends in `.part` gives a
  file name the index refuses, so that file is never counted or evicted. A path that spells the cache
  folder differently from the start call (a symlink, `//`, `./`) is refused by `register`; the bridge
  sends bare names, which work.
- The release requirements REQ-021, REQ-043 and REQ-050 are text outside this repository and were
  never compared with what was built; that comparison is owed before the package is published.
- The open items of the Rust core release stay open: the address of a certificate's revocation list on
  Android is not checked like other origins, the JavaScript proxy has no secret, the playlist with a
  byte-order mark that an earlier QA hunt found is not fixed, and the publish workflow has never run.
- Observed only in Release builds on a virtual device (an iOS simulator and an Android emulator), in
  both example apps; the oldest supported systems (iOS 15.1, Android API 24) and real phones were not
  run. See [`baseline/rust-index-matrix.md`](baseline/rust-index-matrix.md).
