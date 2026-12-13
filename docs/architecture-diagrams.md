# Architecture diagrams

How the library works now that the Rust core is the default engine: who does what, which controls the
developer keeps, and the path from React Native to native code. The diagrams are drawn from the source
(`src/`, `rust/src/`, `ios/`, `android/`). Migration guide: [migration-rust-core.md](migration-rust-core.md).
Measurements: [baseline/rust-only-perf.md](baseline/rust-only-perf.md).

## 1. Two engines and who decides which one runs

The library runs an HTTP server on `127.0.0.1` inside the app. The player asks this server for video, and
the server serves it from the cache or from the CDN. **The Rust core is now the default.** The JavaScript
proxy remains only behind `config.legacyJsProxy: true` (deprecated, to be removed in a later version).

```mermaid
flowchart TD
  P["CacheManagerProvider"]
  Q{"Is there a config?"}
  Q2{"rustPlayback<br/>set explicitly?"}
  LG{"config.legacyJsProxy<br/>= true?"}
  CORE["Rust core (default)<br/>configure(config) or configure({})"]
  LEG["JavaScript proxy (deprecated)<br/>keeps delegate, urlKeyExtractor, onAccess, onEvict"]
  OLD["Old rustPlayback behaviour<br/>(index mode, see README)"]

  P --> Q
  Q -->|"yes"| LG
  Q -->|"no"| Q2
  Q2 -->|"no"| CORE
  Q2 -->|"yes"| OLD
  LG -->|"no"| CORE
  LG -->|"yes"| LEG
```

When a config is refused, **no server runs and there is no fallback to the JavaScript proxy**.
`onConfigError` receives one of these error codes: `CONFIG_INVALID`, `OPTION_REMOVED`, `CORE_MISSING`,
`CORE_INIT_FAILED`, `ENGINE_CONFLICT`.

## 2. Video playback path: JavaScript is not on the data path

```mermaid
flowchart LR
  subgraph legacy["legacyJsProxy (deprecated)"]
    PL1["Video player"] --> S1["Native server<br/>GCDWebServer / NanoHTTPD"]
    S1 -->|"event for every request"| M1["CacheManager (JS)<br/>parse, download, store in cache"]
    M1 -->|"respond"| S1
    M1 --> O1["CDN + cache files"]
  end

  subgraph core["Rust core (default)"]
    PL2["Video player"] --> S2["Rust server<br/>hyper + tokio, 127.0.0.1"]
    S2 --> O2["CDN + cache files"]
    M2["CacheManager (JS)<br/>control only: configure, poll every 500 ms"] -.->|"never touches the data"| S2
  end
```

On the Rust path the core downloads, verifies, writes and serves both HLS and MP4. JavaScript only sets
the configuration, asks for the state, and answers policy questions when the core asks.

## 3. Starting the Rust core

The server is created only when the app is in the foreground. The provider calls `configure`, waits for the
result, and only then starts.

```mermaid
flowchart TD
  A["CacheManagerProvider<br/>config or {} (default)"]
  B["cacheManager.configure(config)<br/>validates: CONFIG_INVALID, OPTION_REMOVED"]
  C["startRustCore() in src/Libs/rustCore.ts<br/>rustServe(port, cacheFolder, ...)"]
  D["TurboModule CacheVideoHttpProxy<br/>iOS: rncv_core_serve, Android: RustCore.serve"]
  E["rust/src/lib.rs: serve()<br/>a single server (static Mutex)"]
  F["rust/src/server.rs: Server::listen()<br/>binds 127.0.0.1, a new 128-bit secret on every start"]
  G["state = ready, returns the port to JS<br/>reverseProxyURL adds the secret to the address"]
  R["Retry with another port"]
  X["state = failed<br/>the player uses the original URL"]
  ERR["onConfigError(error)<br/>no server, no fallback to JS"]

  A --> B
  B -->|"valid"| C --> D --> E --> F
  B -->|"refused"| ERR
  F -->|"success"| G
  F -->|"error"| R
  R -->|"attempts left"| C
  R -->|"out of attempts"| X
```

The core never calls JavaScript. JavaScript asks the core every 500 ms (`RUST_POLL_MS` in
`src/ProxyCacheManager.ts`), so everything the core wants to say travels in the answer to that poll.

## 4. Which controls the developer keeps

The Rust core is fast, but the policy still belongs to the developer. The diagram links each control to
where it is configured and where it can be observed.

```mermaid
flowchart LR
  subgraph dev["Developer sets (CoreConfig)"]
    C1["cache.maxVideos / maxBytes<br/>cache.chooseVictims<br/>cache.protect"]
    C2["keyRules (declarative JSON)<br/>dropParams, keepParams,<br/>dropHost, keepHost, replacePathPart"]
    C3["prefetch<br/>window, concurrency"]
    C4["logging<br/>level, ringSize,<br/>evictionTimeoutMs, onLog"]
    C5["cache.onAccessBatch<br/>clear.onStart"]
  end

  subgraph core2["Rust core carries out"]
    K1["Cache index + eviction<br/>runs even when JS is busy"]
    K2["Cache key generation"]
    K3["Sliding-window prefetch"]
    K4["Log ring + count of lost events"]
  end

  subgraph see["Developer observes"]
    V1["dump(): every video in the cache"]
    V2["explainKey(url): the key and the rules that changed it"]
    V3["status(): policy, size, prefetch"]
    V4["onLog: eviction, policy_fallback,<br/>eviction_all_protected"]
  end

  C1 --> K1
  C2 --> K2
  C3 --> K3
  C4 --> K4
  C5 --> K1
  K1 --> V1
  K1 --> V3
  K2 --> V2
  K4 --> V4
```

## 5. Eviction policy: the core asks, the developer decides, with a deadline

The developer still chooses which video is removed, but the core does not wait for JavaScript forever. If
JavaScript is busy for longer than `logging.evictionTimeoutMs` (default 2000 ms), the core applies its own
built-in policy and records `policy_fallback`. That keeps the size limit in force while JavaScript is busy.

```mermaid
sequenceDiagram
  participant Core as Rust core
  participant JS as CacheManager (JS)
  participant Dev as Developer's chooseVictims

  Note over Core: cache exceeds maxVideos / maxBytes
  Core->>Core: build the candidate list<br/>(oldest first), leaving out protected and in-use videos
  JS->>Core: poll (every 500 ms)
  Core-->>JS: eviction request (id, candidates, protected)
  JS->>Dev: chooseVictims(candidates, request)
  alt answers within evictionTimeoutMs
    Dev-->>JS: list of keys to remove
    JS->>Core: send the answer
    Core->>Core: remove, record an "eviction" event
  else past the deadline (JS busy)
    Core->>Core: use its built-in policy
    Core->>Core: record a "policy_fallback" event
  end
  Core-->>JS: the event arrives in the next poll (onLog)
```

Two things to remember: a video in `cache.protect` is never removed (if every candidate is protected,
nothing is removed and the log records `eviction_all_protected`), and a video that was just read, just added
or is in use is never put on the candidate list.

## 6. Cache key: declarative rules instead of `urlKeyExtractor`

The Rust core cannot run a JavaScript function, so the key is decided by JSON rules. The rules apply in the
order they are written. `explainKey(url)` shows the final key and which rule changed it.

```mermaid
flowchart LR
  U["Original URL<br/>https://cdn.example.com/v/seg-12.ts?id=7&token=abc"]
  R1["dropParams token<br/>drop the token query"]
  R2["keepHost cdn.example.com<br/>keep the host"]
  R3["replacePathPart seg-* → seg<br/>replace a path segment"]
  K["Cache key<br/>(normalised, safe as a file name)"]
  EX["explainKey(url)<br/>{ key, rule, applied: [...] }"]

  U --> R1 --> R2 --> R3 --> K
  K -.-> EX
```

A `replacePathPart` pattern holds only letters, digits, a few file-name symbols, `?` (one character) and `*`
(any run of characters), is at most 64 characters long, and matches one path segment at a time, so matching
always terminates. The rules do not apply to a name that a playlist teaches the core (a relative line with
a query).

## 7. Debugging: the log ring inside the core

```mermaid
flowchart LR
  EV["Events in the core<br/>server, request, download,<br/>eviction, policy_fallback"]
  RING["Log ring<br/>ringSize 1 to 10000 (default 256)"]
  LOST["Lost-event counter<br/>when the ring fills between two polls"]
  POLL["JS polls every 500 ms"]
  CB["logging.onLog(event)"]
  OS["System log<br/>APPLOG {...} (logcat, unified log)"]

  EV --> RING
  RING -->|"full"| LOST
  RING --> POLL --> CB
  LOST --> POLL
  EV --> OS
```

Signed addresses (a query with `signature`, `token`, ...) are hidden from the log. The default log level is
`off`.

## 8. Building Rust and how native code detects it

Detection depends on whether the files are in the right place at build time. The npm package **contains**
the prebuilt output (`rust/dist/android/jniLibs`, `rust/dist/android/verifier.jar`, `rust/dist/ios`), so
users do not need to install Rust.

```mermaid
flowchart TD
  SRC["rust/ (crate rncv_core)<br/>bash scripts/rust/build.sh ios or android"]
  PACK["npm pack<br/>puts rust/dist into the package"]

  subgraph ios["iOS"]
    I1["staticlib .a, 3 targets<br/>rust/dist/ios/RncvCore.xcframework"]
    I2["pod install: the podspec<br/>adds vendored_frameworks if the files exist"]
    I3["When compiling CacheVideoHttpProxy.mm<br/>__has_include('rncv_core.h')"]
    I4["Calls the C ABI (rust/src/ios.rs)<br/>rncv_core_serve, _poll, _stop"]
    I1 --> I2 --> I3 --> I4
  end

  subgraph android["Android"]
    A1["cdylib .so, 4 ABIs<br/>rust/dist/android/jniLibs<br/>+ verifier.jar"]
    A2["android/build.gradle<br/>jniLibs.srcDir packs the .so into the APK"]
    A3["At run time: RustCore.kt<br/>System.loadLibrary('rncv_core')"]
    A4["Matches the JNI names (rust/src/android.rs)<br/>Java_com_cachevideo_RustCore_*"]
    A1 --> A2 --> A3 --> A4
  end

  SRC --> I1
  SRC --> A1
  SRC --> PACK
```

If the Rust core is missing from the build, the app still builds. Then `configure` is refused with
`CORE_MISSING`, no server runs, and there is no fallback to the JavaScript proxy. On iOS, run
`build.sh ios` before `pod install`.

## 9. Bare React Native and Expo

Both use the same autolinking and the same native code. They differ in who declares the permission to call
`127.0.0.1`. Expo Go cannot run the library because it contains native code.

```mermaid
flowchart TD
  subgraph bare["Bare (example/)"]
    B1["ios/ and android/ already exist"]
    B2["Edit by hand<br/>Info.plist ATS,<br/>network security config"]
    B1 --> B2
  end

  subgraph expo["Expo (example-expo/)"]
    E1["app.json: plugins<br/>expo prebuild generates ios/ and android/"]
    E2["app.plugin.js does it for you<br/>Info.plist ATS,<br/>network security config"]
    E1 --> E2
  end

  L["Autolinking<br/>finds the podspec (iOS) and android/ (Gradle)"]
  G["Codegen reads codegenConfig<br/>generates RNCacheVideoHttpProxySpec"]

  B2 --> L
  E2 --> L
  L --> G
```

## 10. JSI and the New Architecture

The library does not hand-write JSI. It declares a TypeScript spec, codegen generates the C++/JSI layer,
and the hand-written parts are Objective-C++ and Kotlin. Rust sits behind that layer and knows nothing about
React Native.

```mermaid
flowchart TD
  J["JS (Hermes): CacheVideoHttpProxy<br/>src/Libs/httpProxy.ts, src/Libs/rustCore.ts"]

  subgraph newarch["New Architecture part"]
    H["JSI: nativeModuleProxy<br/>of React Native"]
    S["C++ TurboModule spec<br/>generated by codegen: ...SpecJSI"]
    H --> S
  end

  N["Hand-written native module<br/>CacheVideoHttpProxy.mm / CacheVideoHttpProxyModule.kt"]
  F["C ABI (iOS) / JNI (Android)"]
  R["Rust core"]

  J --> H
  S --> N --> F --> R
```

| Where it is declared | Role |
|---|---|
| `src/NativeCacheVideoHttpProxy.ts` | the `TurboModule` spec, the input of codegen |
| `src/Libs/nativeProxy.ts` | **the only place** that obtains the native module; it is not exported from the package. `yarn lint` runs `scripts/lint/native-seam.mjs` and fails if a file outside `src/Libs/` (the examples included) imports it |
| `package.json`, `codegenConfig` | the spec name `RNCacheVideoHttpProxySpec` |
| `ios/CacheVideoHttpProxy.mm`, `getTurboModule` | connects the iOS module to the JSI layer |
| `android/.../CacheVideoHttpProxyPackage.kt` | registers `isTurboModule = true` |
| `react-native-cache-video.podspec`, `install_modules_dependencies` | pulls in the New Architecture dependencies |
| `example/`, `example-expo/` | turn on `newArchEnabled` |

## Notes and known limits

- Every measurement comes from virtual devices (iOS simulator, Android emulator) on one Mac. Nothing has
  been measured on a real phone, and the oldest supported system (iOS 15.1, Android API 24) has not been run.
- `prefetch.runInBackground` has no effect yet: the provider still stops the server when the app goes to the
  background, even though the app state is reported to the core through `reportAppState`.
- The first seek in a large uncached MP4 has to wait until the whole file has downloaded (the core buffers up
  to the file limit), and this has not been measured on a device. Memory while reading a range of a large
  uncached MP4 can reach about twice the file size (measured in a Mac process, not on a device).
- On iOS, when JavaScript is busy, the core's prefetch rate is lower than the JavaScript proxy's in the
  measurement (125 against 187.5 segments per second). The full table is in
  [baseline/rust-only-perf.md](baseline/rust-only-perf.md).
- In `src/Libs/httpProxy.ts`, `global.__turboModuleProxy` does not exist in bridgeless mode, so the code
  takes the `NativeModules` branch. That branch still reaches the right TurboModule through
  `nativeModuleProxy` (read from React Native 0.81.6 source, not run to confirm).

More about the Rust core: [rust/README.md](../rust/README.md).
