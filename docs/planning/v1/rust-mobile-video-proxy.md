---
id: "2026-12-06-rust-mobile-video-proxy"
title: "A Rust proxy server on iOS and Android — replacing the server of react-native-cache-video"
date: 2026-12-06
type: knowledge
status: accepted
tags:
  - rust
  - react-native
  - ios
  - android
  - hls
  - video-cache
  - turbomodule
related:
  - "[[rust-overview]]"
  - "[[react-ecosystem]]"
  - "[[ios-swift-development]]"
---

# A Rust proxy server on iOS and Android — replacing the server of react-native-cache-video

> Research dated 2026-12-06 for the repo [nguyenvanphituoc/react-native-cache-video](https://github.com/nguyenvanphituoc/react-native-cache-video) (version 0.5.1, commit `b0067d0`, 2026-08-22).
> Sources are split into three groups in section 9: **(R)** read in the repo source, **(W)** looked up on the web, **(K)** existing knowledge, unverified.

> **Decision (2026-12-07): Rust is chosen as the long-term shared core** for the cache proxy on both iOS and Android. The other options that were considered and why they were not chosen: Appendix A. The role and limits of the TurboModule in the design: Appendix B.

---

## 1. Short conclusion

- The current server is only an **HTTP shell**: every request is pushed to JavaScript; JavaScript downloads from the origin, writes the cache, rewrites the HLS playlist, then sends the **whole body back as base64** to native through `respond()`. **(R)**
- So replacing NanoHTTPD/GCDWebServer with Rust while keeping the `respond()` approach would **gain almost nothing**: the expensive part is the base64 round trip across the bridge, not the server itself.
- Rust is worth it only if the **whole "data plane" moves to Rust**: Rust receives the request, reads the cache from disk, downloads from the origin as a stream, writes to disk while serving the player, rewrites the playlist, and handles Range/206. JavaScript keeps the **control plane** role (start/stop, cache policy, events).
- Main benefits: one source for both platforms, steady memory (no whole segments in the JS heap), lower latency, and fixes for the design flaws in section 3.
- **Rust is chosen** as the long-term shared core (Appendix A). Work proceeds in **phases** (section 8), integrated through a thin TurboModule that calls Rust over the C ABI/JNI, keeping the library's public API unchanged.
- Phase 0 (a quick fix in Kotlin/ObjC, no Rust needed) still comes first, because listening on every network interface is a security flaw that must be closed at once.

### 1.1 Does Rust run on both iOS and Android?

Yes.

- Rust supports the targets `aarch64-apple-ios`, `aarch64-apple-ios-sim` (iOS) and `aarch64-linux-android`, `armv7-linux-androideabi`, `x86_64-linux-android` (Android) out of the box. **(K)**
- Many large apps already use a Rust core on phones: Firefox (Android and iOS), Signal (libsignal), Bitwarden, Matrix/Element (matrix-rust-sdk). **(K)**
- The "localhost proxy written in Rust inside the app" model has been built before: `xue_hua_video_cache` for Flutter (section 7). **(W)**
- Packaging: Android uses `cargo-ndk` to build a `.so`; iOS builds an `.xcframework`. Kotlin and ObjC++ call into them as usual.

### 1.2 Is the speed-up significant?

Yes, but the reason is **not** "Rust is faster than Kotlin/ObjC". Most of the time is spent waiting on the network, which is the same in any language. The slow part is the current design: every byte takes a detour through JavaScript.

| Situation | Today | When Rust handles it directly |
|---|---|---|
| Cache miss | The player waits for the **whole segment to download**, be written to disk, be read back as base64, cross the bridge, and only then gets the first byte | Download and serve to the player at once; the first byte arrives almost together with the origin's |
| Cache hit | The whole file is read into JavaScript, the base64 string is ~33 % larger, copied across the bridge, and decoded in native | Read from disk and send straight on in blocks, without touching JavaScript |
| JavaScript is busy (scrolling a list, rendering) | The request waits until JavaScript is free | Unaffected; Rust runs on its own thread |
| Memory | Each segment sits whole in JavaScript memory, with a few copies | A small, fixed buffer |

An estimated example, **not measured**: a 4 MB segment on a 20 Mbps network.

- Today: the player waits about 1.6 seconds for the download, plus the base64 processing time, before it sees the first byte.
- With streaming: the wait shrinks to the origin's latency, typically a few hundred milliseconds.
- Cache hit on a mid-range Android phone: the base64 round trip through JavaScript can cost tens to hundreds of milliseconds; reading straight from disk takes a few milliseconds.

Users will see video start faster, seek more smoothly, and scroll video lists with less jank.

**Note:** rewriting this part in Kotlin + Swift (without JavaScript) would be nearly as fast. Rust does not win on raw speed. Rust's advantages are:

- One source for two platforms, with the same behaviour.
- Memory safety and thread safety: a data race like the one in `Server.kt` is blocked by the compiler.
- It can be reused for Flutter or desktop later.

In exchange: extra work to set up the build system, a heavier binary (not measured), and a team that needs to know Rust. Real numbers come from the Spike phase (section 8).

---

## 2. The current architecture (R)

```mermaid
sequenceDiagram
    participant P as Player (AVPlayer / ExoPlayer)
    participant N as Native server<br/>(GCDWebServer / NanoHTTPD)
    participant JS as JavaScript<br/>(ProxyCacheManager)
    participant O as Origin / CDN
    participant D as Disk (blob-util)

    P->>N: GET 127.0.0.1:port/x.ts?__hls_origin_url=...
    N->>JS: event httpServerResponseReceived {requestId, url, headers}
    Note over N: Android: a Thread.sleep(10) loop<br/>iOS: holds the completionBlock
    JS->>O: download (blob-util / Android downloadToFile)
    O-->>JS: bytes
    JS->>D: write temp → verify → promote
    JS->>D: read the file back as base64
    JS->>N: respond(requestId, code, type, base64Body, headersJson)
    N-->>P: decode base64, return the whole body at once
```

Key points:

- Only **HLS** goes through the proxy; `reverseProxyURL` returns the original URL for MP4 (`src/ProxyCacheManager.ts:847`). MP4 is downloaded ahead through `useAsyncCache`.
- The proxy URL has the form `http://127.0.0.1:<port><path>?__hls_origin_url=<encoded original URL>` (`src/Utils/util.ts:173`).
- The playlist is rewritten line by line: segment and sub-playlist URIs become proxy URLs (`reverseProxyPlaylist`, `src/Utils/util.ts:212`).
- A segment is downloaded to a temp file, size-checked, renamed atomically, and then **the whole file is read back as base64** to send (`src/ProxyCacheManager.ts:1224`).
- Cache policy (`LFUPolicy`, `LFUSizePolicy`), the persistent registry, `verifiedWrite` and the generation guard (`pinGenerationGuard`) all live in JavaScript.
- The port is random in 49152–65535 with up to 3 retries; the server stops when the app goes to the background (`APP_BACKGROUNDED`).

---

## 3. Flaws and limits of the current server (R)

| # | Problem | Location | Consequence |
|---|---|---|---|
| 1 | `serve()` waits with a `Thread.sleep(10)` loop on a plain `HashMap` | `android/.../httpServer/Server.kt:16`, `:56` | Data race (written from the React Native thread, read from the NanoHTTPD thread); CPU cost; every request occupies a thread |
| 2 | The body crosses the bridge as base64, in one piece | `src/Libs/httpProxy.ts:149`, `src/ProxyCacheManager.ts:1224` | A 2–10 MB segment grows ~33 %, sits whole in the JS heap, then is copied once more in native; the player gets its first byte only when JS finishes |
| 3 | **Listens on every network interface** | iOS does not set `GCDWebServerOption_BindToLocalhost` → `INADDR_ANY` (`GCDWebServer.m:531`); Android `NanoHTTPD(port)` passes no hostname | Another machine on the same Wi-Fi can call the proxy and use `__hls_origin_url` to make the app fetch any URL (an open proxy) |
| 4 | Always advertises Bonjour with a `serviceName` | `ios/CacheVideoHttpProxy.mm:109` | The service shows up on the local network; may trigger the iOS 14+ Local Network permission (needs checking on a real device) |
| 5 | All handling runs on the JS thread | all of `ProxyCacheManager` | When JS is busy (rendering lists, scrolling) the player waits |
| 6 | Two different native sources (Kotlin + Objective-C, with GCDWebServer source bundled) | `android/`, `ios/` | Behaviour drifts apart, and bugs must be fixed twice |

Flaws 3 and 4 should be fixed immediately even without Rust: add `BindToLocalhost = YES`, remove Bonjour, and call `NanoHTTPD("127.0.0.1", port)`.

---

## 4. Proposed architecture

```mermaid
flowchart TB
    subgraph App["React Native app"]
        JS["JavaScript (control plane)<br/>CacheManagerProvider, hooks,<br/>policy, events"]
        TM["Thin TurboModule<br/>Kotlin + ObjC++"]
        subgraph Core["Rust core (librncv)"]
            S["HTTP server<br/>hyper 1.x, 127.0.0.1 only"]
            R["Router<br/>playlist | segment | MP4"]
            C["Cache store<br/>index + files + LRU by bytes"]
            H["HTTP client<br/>reqwest/rustls or native callback"]
            M["M3U8 playlist rewriter"]
        end
    end
    P["AVPlayer / ExoPlayer"] -->|GET Range| S
    S --> R --> C
    R --> M
    C -->|miss| H --> O["Origin / CDN"]
    H -->|stream tee: write to disk + serve player| C
    JS <-->|start/stop/config<br/>cache events| TM <-->|C ABI / JNI| Core
```

### 4.1 Rust components (K)

| Component | Choice | Notes |
|---|---|---|
| Runtime | `tokio` (`rt-multi-thread`, 1–2 workers) | Runs on a thread Rust creates itself; never touches the main thread |
| HTTP server | `hyper` 1.x + `hyper-util` | Low-level enough to control Range and streaming bodies; `axum` is more convenient but heavier, and no complex router is needed |
| HTTP client | `reqwest` + `rustls` + `rustls-platform-verifier` | See section 5.2 for the trade-off |
| M3U8 parsing | `m3u8-rs` or hand-written line by line | The current logic in `util.ts` is simple and translates straight to Rust |
| Cache index | a JSON/bincode file, or `redb`/SQLite | Atomic writes (temp → rename), like today's `verifiedWrite` |
| Logging | `tracing` → `oslog` (iOS), `android_logger` | |

### 4.2 Behaviour to preserve

- The proxy URL format and the `__hls_origin_url` parameter.
- Stop on background, run again on foreground; Apple recommends closing the listening socket when the app is suspended and reopening it on return (TN2277) **(W)**. The Rust server must stop cleanly and be able to bind again at once (`SO_REUSEADDR`).
- A random port with 3 retries; `start()` returns the bound port.
- An error always ends in a response (400/500), and a request is never left hanging.
- The playlist is stored on disk in its **original** form; the rewritten copy is made when it is served, because the port changes between runs.
- Range: return 206 + a correct `Content-Range`; forward `Range` to the origin on a cache miss.

### 4.3 Segment flow on a cache miss (tee streaming)

1. Receive the `GET` and look up the index by cache key (the same algorithm as `CacheKeyPolicy`, so old caches are reused).
2. On a miss, send the request to the origin with filtered headers (drop `Host`, `remote-addr`...).
3. For each chunk received: write it to a temp file **and** push it to the player at once.
4. At the end: compare the size with `Content-Length`, rename atomically, update the index, and emit an event to JavaScript.
5. If the player disconnects midway: depending on configuration, finish downloading to keep it in the cache, or cancel and delete the temp file.
6. Two players asking for the same segment: the second request reads along the file being written (or waits), so it is not downloaded twice.

---

## 5. Three hard design decisions

### 5.1 Who owns the cache index?

Today JavaScript is the source of truth (registry, LFU, generation guard). When Rust writes the files, there are two ways:

| | A. Rust owns the index | B. JavaScript still owns the index |
|---|---|---|
| How | Rust keeps the index, LRU/LFU by bytes, and eviction. JS calls `clearCache`, `removeCachedVideo`, `stats` through the TurboModule | Rust writes the file then emits an `assetWritten {key, path, bytes}` event; JS updates the registry and orders deletions |
| Pro | One source of truth, no race between the two sides; eviction runs even when JS is busy | Fewer changes; keeps `LFUSizePolicy` and the existing Jest tests |
| Con | The policies must be rewritten and tested in Rust; a user's custom `MemoryCachePolicyInterface` is hard to keep | Both sides touch the same file (Rust serves, JS deletes) → needs locking/generations; eviction still depends on JS |
| Fits | The final phase | The transition phase |

Proposal: **B first, A later**. With B, Rust checks the generation issued by JS before promoting, as `pinGenerationGuard` does today.

### 5.2 The HTTP client for the origin

| Approach | Pro | Con |
|---|---|---|
| `reqwest` + `rustls` (+ `rustls-platform-verifier`) | Everything stays in Rust, streaming is natural, identical on both platforms | Does not use the app's OkHttp interceptors, does not follow the system proxy, does not follow the app's trust/pinning configuration; larger binary |
| A callback into the native client (OkHttp on Android, `URLSession` on iOS) through a Rust trait | Keeps today's network behaviour exactly (Android already uses React Native's `OkHttpClientProvider`) | Complex: bytes must be streamed across the FFI in chunks; two implementations |

Proposal: `reqwest` by default, with an `OriginFetcher` trait so that an app that needs pinning or interceptors can plug in a native client.

### 5.3 How to connect Rust to React Native

| Approach | Description | Risk |
|---|---|---|
| `uniffi-bindgen-react-native` | Generates a TurboModule (C++/JSI) straight from `#[uniffi::export]`; released by Mozilla and Filament **(W)** | Not yet 1.0 (the 0.31.0-x line), about to be renamed `uniffi-bindgen-javascript` **(W)**; adds a code-generation step |
| A thin hand-written TurboModule + C ABI/JNI | Keeps `NativeCacheVideoHttpProxy.ts` as it is; Kotlin calls the `.so` through JNI (the `jni` crate), ObjC++ calls the `extern "C"` functions in the xcframework | A few glue functions to write by hand; the API is small so the work is small |

Proposal: **hand-write it**, because the API is very small (`start`, `stop`, `configure`, a few cache commands, one event channel) and the README promises to keep the public API. Re-evaluate `uniffi` when it reaches 1.0.

Packaging:

- Android: `cargo-ndk` builds `arm64-v8a`, `armeabi-v7a`, `x86_64` (emulator) → `jniLibs/`; run it in Gradle, or build ahead and ship with the npm package.
- iOS: build `aarch64-apple-ios`, `aarch64-apple-ios-sim`, `x86_64-apple-ios` → `xcodebuild -create-xcframework` → declare `vendored_frameworks` in the podspec.
- Ship **prebuilt binaries** in the npm package so users do not need to install Rust; Expo prebuild runs as before.

---

## 6. Platform-specific notes

**iOS**

- Binding `127.0.0.1` needs no Local Network permission; remove Bonjour **(K, needs a test on a device)**.
- ATS: the Expo plugin already adds an exception for `localhost`/`127.0.0.1` only — keep it.
- AVPlayer with HLS: the playlist needs the right `Content-Type` (`application/vnd.apple.mpegurl` or `application/x-mpegurl`); for MP4 through the proxy, AVPlayer demands correct Range/206 **(K)**.
- Background: the system may reclaim the socket without telling the app; stop the server and bind again on return **(W)**. If background audio must keep playing, the server has to stay alive; then check whether the socket is still usable.

**Android**

- `network-security-config` opens cleartext only for `127.0.0.1` — keep it.
- ExoPlayer/Media3 has its own `CacheDataSource`; the proxy is still useful for one shared cache across both platforms and for `react-native-video`.
- Doze/background: today's behaviour is to stop the server; keep that.
- Set `panic = "abort"` or wrap calls in `catch_unwind` at the FFI boundary so a panic does not crash the app in a confusing way.

---

## 7. State of similar projects (W)

- `xue_hua_video_cache` (Flutter, Apache-2.0): a Rust core called through `flutter_rust_bridge` 2.12, built with Cargokit; it has a localhost proxy, an in-memory + disk LRU, a Range-based download pool (2 MB segments by default), and MP4/M3U8 detection; it binds `127.0.0.1` and needs the ATS and cleartext exceptions, as this repo does. The package page does not say which HTTP crate it uses. This is the closest proof that a "Rust proxy inside a mobile app" works on both iOS and Android.
- `stream-download`: a Rust crate that downloads a stream into a local cache; worth a look for how it stores by byte range.
- An idea worth borrowing from the Dart package `streaming_video_cache`: cache only the byte ranges that were played, with an LRU limit.
- The previous generation did not use Rust: KTVHTTPCache (iOS), AndroidVideoCache (Android) **(K)**.

---

## 8. Proposed roadmap

| Phase | Content | Verification result |
|---|---|---|
| 0. Quick fix (no Rust) | Bind `127.0.0.1`, remove Bonjour, replace `HashMap` + `sleep` with `ConcurrentHashMap` + `CompletableFuture` | The existing Jest tests still pass; another machine on the LAN cannot call the proxy |
| 1. Spike | A minimal Rust crate: a hyper server serving a static file with Range, packaged as an xcframework + `.so`, called from a TurboModule | Play a pre-cached HLS on a real iPhone and Android device; measure binary size per ABI and start-up time |
| 2. Data plane, index in JS (5.1-B) | Playlist + segment + tee streaming + playlist rewriting in Rust; an `assetWritten` event for JS | Compare with the old version: time to first byte, JS heap memory while scrolling a video list, cache hit rate |
| 3. Index in Rust (5.1-A) | LRU by bytes, eviction, registry, `clearCache` | `verifiedWrite`/registry can be removed from JS; tests move to `cargo test` + integration tests |
| 4. Expansion | MP4 through the proxy (Range), prefetch in Rust, recovery after network loss | |

Things to measure, **no numbers yet**: binary size (tokio + hyper + rustls) per ABI; time to first byte before and after; peak memory while playing 1080p HLS.

---

## 9. Sources

**(R) Read in the repo source** (commit `b0067d0`):

- `android/src/main/java/com/cachevideo/httpServer/Server.kt`, `CacheVideoHttpProxyModule.kt`
- `ios/CacheVideoHttpProxy.mm`, `ios/GCDWebServer/GCDWebServer/Core/GCDWebServer.m`
- `src/NativeCacheVideoHttpProxy.ts`, `src/Libs/httpProxy.ts`, `src/ProxyCacheManager.ts`, `src/Utils/util.ts`, `src/Utils/constants.ts`, `README.md`

**(W) Looked up on the web:**

- [Introducing Uniffi for React Native: Rust-Powered Turbo Modules — Mozilla Hacks](https://hacks.mozilla.org/2024/12/introducing-uniffi-for-react-native-rust-powered-turbo-modules/)
- [uniffi-bindgen-react-native — documentation](https://jhugman.github.io/uniffi-bindgen-react-native) · [version 0.31.0-6](https://newreleases.io/project/github/jhugman/uniffi-bindgen-react-native/release/0.31.0-6)
- [Apple TN2277 Networking and Multitasking](https://developer.apple.com/library/prerelease/mac/technotes/tn2277/_index.html)
- [Apple Developer Forums: TCP server socket for localhost broken after background](https://developer.apple.com/forums/thread/85038)
- [xue_hua_video_cache (pub.dev)](https://pub.dev/packages/xue_hua_video_cache)
- [stream-download (docs.rs)](https://docs.rs/crate/stream-download/0.24.2)
- [streaming_video_cache (pub.dev)](https://pub.dev/documentation/streaming_video_cache/latest/)

**(K) Existing knowledge, unverified:** the choice of crates in section 4.1, AVPlayer's Range requirements, iOS not asking for the Local Network permission when only binding loopback, KTVHTTPCache/AndroidVideoCache.

---

## Appendix A. Options considered and why Rust

Decision of 2026-12-07: **Rust is the long-term shared core.** The other options:

### A.1 No proxy, use the player's own cache

- **Android, Media3/ExoPlayer (`SimpleCache` + `CacheDataSource`):** the cache lives inside the player and supports HLS, DASH, MP4, Range, size-based LRU, and prefetch. This is the best approach on Android alone. `react-native-video` 6+ has a `bufferConfig.cacheSizeMB` option on Android **(K, check per version)**.
- **iOS has no equivalent for HLS:** `AVAssetResourceLoaderDelegate` works well for MP4 but makes it hard to cache HLS segments; `AVAssetDownloadURLSession` downloads a whole video for offline viewing and the app cannot run its own LRU **(K)**.
- **Not chosen because:** each platform gets its own approach, with no shared cache policy, prefetch API or behaviour. iOS still needs a proxy.

### A.2 A separate native proxy per platform, rewritten properly

- iOS: `GCDWebServerStreamedResponse`, SwiftNIO or `NWListener`; use KTVHTTPCache as a reference. Android: NanoHTTPD with chunked responses, Ktor CIO; use AndroidVideoCache as a reference (no longer developed) **(K)**.
- Speed is close to Rust's, because what is slow is the JavaScript/base64 round trip, not the language. The least effort.
- **Not chosen as the long-term target because:** two sources, bugs fixed twice, behaviour drifts easily; Kotlin/Swift can still hit data races like the one in `Server.kt`. The quick fixes are still used in phase 0.

### A.3 A shared core in another language

| Option | Pro | Why not chosen |
|---|---|---|
| **C++** (cpp-httplib, Boost.Beast, libcurl) | Plugs straight into the C++ TurboModule; many libraries | Not memory-safe; a crash in the proxy is a crash of the whole app, and hard to find |
| **Go** (gomobile) | A solid `net/http`, the fastest way to write a server | It has a garbage collector and its own runtime, so the binary is heavier; gomobile limits the types; the Go runtime needs extra handling when an iOS app goes to the background **(K)** |
| **Kotlin Multiplatform** (Ktor CIO) | The Android team knows Kotlin | The server ecosystem on iOS is thin; it connects to React Native through many layers |

### A.4 Comparison table

| Criterion | Player cache | Native done right | **Rust** | C++ | Go |
|---|---|---|---|---|---|
| Speed | Best (Android) | Very good | Very good | Very good | Good |
| One source | No | No | **Yes** | Yes | Yes |
| Memory / thread safety | Yes | Partial | **Yes, checked at compile time** | No | Yes (with a GC) |
| Effort | Low | Low–medium | Medium–high | Medium–high | Medium |
| App size | No increase | No increase | Moderate increase (to be measured) | Small increase | Larger increase |
| HLS on iOS | No | Yes | Yes | Yes | Yes |

### A.5 Why Rust

- One source for iOS and Android, with the same behaviour.
- Memory safety and thread safety are checked by the compiler; whole classes of bugs, like the data race in `Server.kt` or C++'s memory crashes, are removed.
- No garbage collector: memory is steady while streaming video.
- A mature networking ecosystem (`tokio`, `hyper`, `reqwest`, `rustls`); large mobile apps already use a Rust core, and there is a precedent for a Rust video proxy on mobile (section 7).
- It can be reused for Flutter or desktop later.

**The accepted cost:** the team must learn Rust; there is an extra build step for both platforms (ship prebuilt binaries so library users do not need Rust); app size grows, to be measured in the Spike phase.

---

## Appendix B. The TurboModule in this design

### B.1 What a TurboModule is

- The way to write a native module in React Native's new architecture (the default since RN 0.76).
- Built on **JSI**: JavaScript calls C++ functions directly instead of sending JSON across the bridge.
- **Codegen** reads a TypeScript spec file (in this repo, `src/NativeCacheVideoHttpProxy.ts`) and generates a C++ class, a Kotlin interface and an Objective-C protocol. If the native side implements a wrong signature, the build breaks.
- Initialised on demand (lazy); can be called synchronously.
- A TurboModule is for logic without a UI; native UI components use Fabric (for example `react-native-video`).

### B.2 Weak points and how the design avoids them

| Weak point | Trace in the repo (R) | How the Rust design avoids it |
|---|---|---|
| Codegen has no convenient type for binary data | The video body is sent as base64 through `respond()` | Video bytes do not pass through the TurboModule; they go straight from Rust to the player |
| Complex types are poorly supported | Headers are passed as a `headersJson` string | Keep the control API small, with simple types |
| One shared spec for two platforms | iOS must have a fake `downloadToFile` that returns `NOT_IMPLEMENTED` | The logic lives in Rust, shared by both platforms |
| `null` still slips through at run time | A non-null Kotlin parameter that receives `null` crashes the React instance | Check inputs at the FFI boundary; Rust uses `Option` |
| A native error brings down the whole app | — | Rust is memory-safe; wrap calls in `catch_unwind` at the FFI boundary |
| Threading is hard to get right | A note about avoiding deadlock when `dispatch_sync` targets the main thread | Rust runs on its own runtime; it reports events only back to the JavaScript thread |
| A synchronous call can block JavaScript | — | Everything that takes time returns a `Promise` |
| Complex, hard to debug, slow to build, does not run in Expo Go | The README requires a dev build | Accepted; keep the Kotlin/ObjC++ glue as thin as possible |

### B.3 The TurboModule's role after the move to Rust

The TurboModule becomes only a **control bridge**: `start`, `stop`, `configure`, the cache commands (`clearCache`, `removeCachedVideo`, statistics) and one event channel (`assetWritten`, server state). Video data never passes through it.
