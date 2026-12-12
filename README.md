# react-native-cache-video

Cache video for React Native: HLS and MP4 played through a small server on `127.0.0.1` inside your app.
**The server is a Rust core by default**: it downloads, verifies, saves and serves the video without
JavaScript on the data path, while **you keep the policy**: what is evicted, what a cache key is, and what
is logged.

- [x] Download and read video / HLS video from cache
- [x] Cache policy for video, by number of videos or by bytes, with your own `chooseVictims`
- [x] Cache policy for HLS — playlist + segments evicted as one whole asset
- [x] HLS caching for dynamic URLs (CloudFront-signed and similar), with declarative `keyRules`
- [x] Pre-caching for a list / while scrolling
- [x] Byte-Range support for segments — see [Byte-range status](#byte-range-status)
- [x] Debugging: `dump()`, `status()`, `explainKey(url)` and a log ring (`logging.onLog`)

> Every ticked box is covered by the jest suite. Speed figures are of virtual devices only and claim no
> gain: see [Performance and what is not measured](#performance-and-what-is-not-measured).

**Contents:** [Quick start](#quick-start) · [How it works](#how-it-works) ·
[Configuration](#configuration) · [Requirements](#requirements) · [Installation](#installation) ·
[Security](#security) · [Usage](#usage) · [Legacy modes](#legacy-modes-deprecated) ·
[Performance](#performance-and-what-is-not-measured) · [Changelog](#changelog) ·
[Known limitations](#known-limitations)

## Quick start

```tsx
import { CacheManagerProvider } from 'react-native-cache-video';

// No config: the Rust core runs with its defaults (no size limit).
<CacheManagerProvider>{children}</CacheManagerProvider>;

// Bound the cache and say what you want logged.
<CacheManagerProvider
  config={{
    cache: { maxVideos: 20 },
    logging: { level: 'info', onLog: (event) => console.log(event) },
  }}
  onConfigError={(error) => console.warn(error.code)}
>
  {children}
</CacheManagerProvider>;
```

Then resolve a playable address and give it to your player. The hook waits for the server and re-resolves
after a restart:

```tsx
import { useAsyncCache } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
React.useEffect(() => {
  setVideoPlayUrlBy(videoUrl);
}, [setVideoPlayUrlBy, videoUrl]);

<Video source={{ uri: cachedVideoUrl }} />;
```

`cacheManager.reverseProxyURL(url)` (from `useProxyCacheManager()`) gives the same address directly.

A `config` that is refused starts nothing: no server, and **no fallback to the JavaScript proxy**.
`onConfigError` says why.

<!-- rust-only:start -->
### Coming from an earlier version

**The Rust core is the default engine.** The JavaScript proxy is kept only behind `config={{ legacyJsProxy: true }}`, which is **deprecated**. These
options were removed and are refused with `OPTION_REMOVED` unless `legacyJsProxy` is true. The full guide is
[`docs/migration-rust-core.md`](docs/migration-rust-core.md).

| Removed | Use instead |
|---|---|
| `delegate` | `cache.chooseVictims`, plus the `eviction` and `policy_fallback` events of `logging.onLog` |
| `urlKeyExtractor` | `keyRules` and `cacheManager.explainKey(url)` |
| `onAccess` | `cache.onAccessBatch` (counts of reads, in batches) |
| `onEvict` | the `eviction` event of `logging.onLog` |
| `HttpProxy`, `CacheVideoHttpProxy` (exports of the raw native module) | `CacheManagerProvider`, `useProxyCacheManager()` and `useAsyncCache()`; `BridgeServer` is still exported |
| `FreePolicy`, `LFUPolicy`, `LFUSizePolicy` as `cachePolicy` | `cache.maxVideos` or `cache.maxBytes`. On a provider with no `config` the three are still read and mapped for you; any other policy class is refused with `OPTION_REMOVED` |

**Provider default.** A provider with no `config` runs the Rust core. `rustPlayback` given explicitly keeps its older behaviour (see [Legacy modes](#legacy-modes-deprecated)).

**Protect list.** `cache.protect` is a list of keys, spelled as `dump` lists them (and as `explainKey` answers), that the core never evicts: not offered to `chooseVictims`, not deleted by its reply, not deleted by the built-in policy.

**Not measured.** Nothing is measured on real phones or on the oldest supported systems (no virtual device of an older system is installed, so those cells are `not accepted`). Speed figures are of virtual devices; see [Performance and what is not measured](#performance-and-what-is-not-measured). No gain is claimed here.

<!-- rust-only:end -->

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
a poll. More diagrams, in Vietnamese, are in [`docs/architecture-diagrams.md`](docs/architecture-diagrams.md).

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

## Configuration

One object, `CoreConfig`, on `<CacheManagerProvider config={...}>` or `cacheManager.configure(config)`:

```ts
const config: CoreConfig = {
  cache: {
    maxVideos: 20, // or maxBytes, not both
    chooseVictims: (candidates, request) => [candidates[0].key], // optional, may return a promise
    onAccessBatch: (batch) => {}, // [{ key, count }]
    protect: ['cdn.example.com/intro'], // keys as dump() lists them
  },
  prefetch: { window: 3, concurrency: 1, runInBackground: true },
  keyRules: [{ rule: 'dropParams', params: ['token'] }],
  logging: { level: 'info', ringSize: 256, evictionTimeoutMs: 2000, onLog },
  clear: { onStart: false },
};
```

| Field | Meaning | Default |
|---|---|---|
| `cache.maxVideos` / `cache.maxBytes` | the limit the core enforces by itself (whole numbers from 1, not both) | no limit |
| `cache.chooseVictims` | picks the videos to drop; gets the candidates (least recently used first) and the request | the core's own policy |
| `cache.onAccessBatch` | counts of reads, delivered in batches | off |
| `cache.protect` | keys never evicted (at most 10000; a later `configure` replaces the list). When every video is protected nothing is evicted and the log says `eviction_all_protected` | `[]` |
| `prefetch.window` | videos kept warm, 0 to 1000 | 3 |
| `prefetch.concurrency` | videos downloading at once, 1 to 16 (the files of one video go up to four at a time) | 1 |
| `prefetch.runInBackground` | **no effect today**: the provider stops the server in the background | `true` |
| `keyRules` | what makes a cache key, as JSON rules applied in order: `dropParams`, `keepParams`, `dropHost`, `keepHost`, `replacePathPart` (glob pattern of at most 64 characters) | the default signing-param list |
| `logging.level` | `off`, `error`, `warn`, `info`, `debug` | `off` |
| `logging.ringSize` | events kept between polls, 1 to 10000; a lost-events counter says when it overflowed | 256 |
| `logging.evictionTimeoutMs` | how long the core waits for `chooseVictims`, 1 to 60000; after it the core applies its own policy and logs `policy_fallback` | 2000 |
| `logging.onLog` | receives each event; signed query values are hidden | none |
| `clear.onStart` | empty the cache when the core starts | `false` |
| `legacyJsProxy` | **deprecated**: serve with the JavaScript proxy | `false` |

**Typed calls on the manager** reject with a stable code (`NOT_CONFIGURED`, `INVALID_ARGUMENT`,
`CORE_REFUSED`) and never crash the app on a wrong value:

| Call | What it does |
|---|---|
| `configure(config)` | validates and applies the configuration (`CONFIG_INVALID`, `OPTION_REMOVED`, `CORE_MISSING`, `CORE_INIT_FAILED`, `ENGINE_CONFLICT`) |
| `dump()` | every cached video: `key`, `size`, `files`, `count`, `lastAccess`, `loose` |
| `status()` | policy, capacity, entries, files, bytes, and the state of prefetch |
| `explainKey(url)` | the key of an address and the rule that shaped it |
| `prefetch(urls)`, `remove(key)`, `clear()` | warm, drop one video, empty the cache |
| `reportAppState('active' \| 'background')` | tells the core the app state (the provider calls it) |
| `reverseProxyURL(url)` | the player address: HLS, and `.mp4` / `.m4v` (fragment dropped, query kept); anything else is `UNSUPPORTED_URL` |

## Requirements

**As of v0.4.0 this library is New-Architecture-only.**

- React Native **>= 0.76** (New Architecture / bridgeless — the 0.76 default)
- The old bridge architecture is **not supported**; use v0.3.x on RN < 0.76 / old-arch apps
- Android: Kotlin implementation extending the codegen-generated TurboModule spec (minSdk 24, JDK 17)
- iOS: Obj-C++ TurboModule (iOS >= 15.1); events are emitted through a bridgeless-safe path
- Events still arrive via `DeviceEventEmitter` (`httpServerResponseReceived` stays internal to the library)

> **Library floor vs. example toolchain:** the published library still supports **RN >= 0.76** (its minimum is unchanged). The bundled `example/` app is pinned to **RN 0.81.6** so it builds under **Xcode 26.4** (iOS 26 SDK) and the current Android 16 / AGP 8.11 toolchain — see the changelog note below.

## Installation

with npm

```sh
npm install react-native-blob-util react-native-url-polyfill react-native-cache-video
```

with yarn

```sh
yarn add react-native-blob-util react-native-url-polyfill react-native-cache-video
```

### Use with Expo

This library ships a **custom TurboModule** (a native localhost HTTP proxy), so it does **not**
run in **Expo Go**. Use an [Expo Dev Client](https://docs.expo.dev/develop/development-builds/introduction/)
with prebuild (Continuous Native Generation):

1. Install the library and its peers:

   ```sh
   npx expo install react-native-cache-video react-native-blob-util react-native-url-polyfill react-native-video
   ```

2. Add the config plugin to your `app.json` / `app.config.js`:

   ```json
   {
     "expo": {
       "plugins": ["react-native-cache-video"]
     }
   }
   ```

3. Generate the native projects and run a dev build:

   ```sh
   npx expo prebuild
   npx expo run:android   # or: npx expo run:ios
   ```

**What the plugin does** — nothing beyond what the proxy needs, scoped to loopback only:

- **Android:** writes a `network-security-config` that permits cleartext traffic **only** to
  `127.0.0.1` and `localhost` (no blanket `usesCleartextTraffic`), and points
  `<application android:networkSecurityConfig>` at it. If your app already declares one, the
  plugin leaves it untouched and warns.
- **iOS:** adds an App Transport Security exception (`NSExceptionAllowsInsecureHTTPLoads`) for
  `localhost` / `127.0.0.1` only — it does **not** set `NSAllowsArbitraryLoads`.

The TurboModule itself links through standard React Native autolinking, which `expo prebuild`
respects — the plugin adds no autolinking glue.

> A complete, runnable sample lives in [`example-expo/`](./example-expo) (Expo SDK 54, new
> architecture, dev-client). The scrolling-list demo currently lives only in
> [`example/`](./example) (`VideoList`).

### Setup of the Rust core

**You need no Rust toolchain.** The package holds the built core for Android (`armeabi-v7a`,
`arm64-v8a`, `x86`, `x86_64`) and iOS (device and simulator), and the classes of the certificate
verifier it uses. Install the package as above; nothing else is built on your machine. A download is
about 14 MB. Without the core in a build, `configure` is refused with `CORE_MISSING`.

Setup in a React Native CLI app, which the Expo config plugin does for an Expo app:

- **Android:** a network security config that allows cleartext traffic to `127.0.0.1` and `localhost`
  only, and `android:networkSecurityConfig="@xml/network_security_config"` on `<application>`:

  ```xml
  <network-security-config>
    <domain-config cleartextTrafficPermitted="true">
      <domain includeSubdomains="false">127.0.0.1</domain>
      <domain includeSubdomains="false">localhost</domain>
    </domain-config>
  </network-security-config>
  ```

  No Maven repository is to be declared, and nothing in the app's Gradle files changes. With
  minification on, the package's own rules keep what the core needs.
- **iOS:** an App Transport Security exception with `NSExceptionAllowsInsecureHTTPLoads` for the
  domains `127.0.0.1` and `localhost` in `Info.plist`; run `pod install`.

**Upgrading from 0.5.x:** an address from `reverseProxyURL` holds this start's secret and port, so an app
that stored a proxy address resolves it again after each start (ask `reverseProxyURL` again; do not store its
answer). Such an address from an earlier version is answered 403.

## Security

**With the Rust core (the default) every request needs a secret; with the JavaScript proxy
(`legacyJsProxy`) there is no authentication.** The library runs a small HTTP server inside your app, so that
the video player can read through the cache, and while it runs another app on the same device that finds its
port could use it. The core closes that: each start makes a secret and the server refuses a request without it.
The JavaScript proxy has no secret.

**What the server does**

- It listens on loopback only (`127.0.0.1` on Android; `127.0.0.1` and `::1` on iOS). Other
  devices on the network cannot connect, and nothing is advertised over Bonjour.
- `CacheManagerProvider` runs it while the app is in the foreground and stops it when the app
  leaves the foreground.
- It serves `GET` and `HEAD` only. Other methods are refused.
- A request cannot choose a path on disk: cache file names are derived by the library.

**What the Rust core adds**

- **A secret of each start.** 128 bits of the system's random source. The address that
  `cacheManager.reverseProxyURL` gives carries it, and so does every address of a playlist the core
  rewrites. A request without it, with another one, or with two is answered 403 before anything is
  fetched or read. An address you build by hand from the server's port is answered 403 as well; use
  `cacheManager.reverseProxyURL`. The secret is not in `getServerState()`, not in the core's log, and
  not in the example apps' reports. It is in the address you give the player, so do not log that.
- **No private origins.** The core refuses (403) an origin that is a private or loopback address:
  `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `127.0.0.0/8`, `169.254.0.0/16`, `100.64.0.0/10`,
  `0.0.0.0/8`, `localhost` and `*.localhost`, their IPv6 forms (`::1`, `fc00::/7`, `fe80::/10`, mapped
  IPv4), a name whose lookup gives one, and a redirect to one. A name is looked up once and only the
  public addresses it gives are connected to.
- **Limits.** One playlist is at most 8 MiB, one file at most 2 GiB (a longer answer is refused, or cut
  when it did not say its length), 64 connections are served at once (the next one waits for a free
  place), and an origin that is silent for 30 s is given up on (502). The total size of the cache is
  not a default of the core: bound it with `cache.maxVideos` or `cache.maxBytes`.

**What it does not protect against**

- **The JavaScript proxy has no authentication.** With the core, a secret is not an identity
  of an app: another app that can read your app's memory or logs has it.
- **Cached files are not encrypted.** They sit in your app's cache folder as downloaded.
- **A cached segment is served without asking the origin again**, so an expired or revoked signed
  URL does not remove the cached copy. Delete cached files with `clear()` (`clearCache` in the legacy modes); `remove(key)` drops a single video.
- This is a cache, not content protection (DRM).

**Network settings in your app**

The player talks to the server over plain HTTP on loopback; the server fetches from your origin
using the scheme of the video URL, so use `https` origins. The [Expo config plugin](#use-with-expo)
allows cleartext traffic to loopback only. In a React Native CLI app, if a Release build blocks
requests to `127.0.0.1`, allow cleartext for `127.0.0.1` and `localhost` only, not for all traffic.

## Usage

[react-native-video](https://github.com/react-native-video/react-native-video.git) plays the address. You
can run the [example](example/) folder. It shows two cases: a single video item viewed in detail, and a list
of videos.

### 1. Simple — no provider

- Clear the cache folder yourself via `cacheManager.cacheFolder` from `useProxyCacheManager`
- **This case does not support HLS caching** — use the provider for that

```js
// your customize video component
import { useAsyncCache } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();

React.useEffect(() => {
  setVideoPlayUrlBy(uri);
}, [setVideoPlayUrlBy, uri]);

<Video source={{ uri: cachedVideoUrl }} />;
```

### 2. With provider — managed cache and eviction policy

Create the policy once (`useRef`, or a module-level instance) so re-renders don't reset it.

```js
import {
  CacheManagerProvider,
  FreePolicy,
  LFUPolicy, // least-frequently-used, by video COUNT
} from 'react-native-cache-video';

// provide your component access to the Cache context
<CacheManagerProvider cachePolicy={policyInstance}>
  {/* your component */}
</CacheManagerProvider>;

// or, the same bound written as the core's own configuration
<CacheManagerProvider config={{ cache: { maxVideos: 5 } }}>
  {/* your component */}
</CacheManagerProvider>;
```

`CacheManagerProvider` accepts:

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `cachePolicy` | `MemoryCachePolicyInterface` | `FreePolicy` | eviction strategy. With the Rust core (the default) and no `config`, `LFUPolicy(n)` becomes `cache.maxVideos: n`, `LFUSizePolicy(mb)` becomes `cache.maxBytes`, and `FreePolicy` is no limit (one log line says so); any other policy class is refused with `OPTION_REMOVED` and nothing starts. Not used when `config` is given: set `config.cache` |
| `devMode` | `boolean` | `true` | verbose logging |

### 3. Size-bounded eviction for HLS — `LFUSizePolicy`

`LFUPolicy` counts *entries*, which is meaningless for HLS: one playlist plus a hundred segments
is one video but a hundred files. `LFUSizePolicy` bounds the cache by **bytes**, and evicts an
HLS asset as a whole (playlist + every registered segment):

```js
import { CacheManagerProvider, LFUSizePolicy } from 'react-native-cache-video';

const policy = React.useRef(new LFUSizePolicy(500)).current; // capacity in MB

<CacheManagerProvider cachePolicy={policy}>{children}</CacheManagerProvider>;

// the same bound as the core's own configuration (500 MB, in bytes)
<CacheManagerProvider config={{ cache: { maxBytes: 500 * 1024 * 1024 } }}>
  {children}
</CacheManagerProvider>;
```

With the Rust core, `cachePolicy` is read only when the provider has no `config` and no `rustPlayback`; otherwise set `config.cache`.

The constructor takes **megabytes** and converts internally to bytes.

### 4. Pre-caching a list while scrolling — `usePrefetch`

`usePrefetch` wires a `FlatList`'s viewability signal into a distance-sorted sliding window.
Items entering the window are warmed; items leaving it are cancelled; prefetch never competes
with active playback.

```jsx
import { usePrefetch } from 'react-native-cache-video';

const urls = items.map((i) => i.uri);

const { currentIndex, onViewableItemsChanged, viewabilityConfig } = usePrefetch(urls, {
  ahead: 3, // warm 3 items ahead of the visible one
  behind: 1, // and 1 behind
  segmentCount: 2, // for HLS: playlist + first N segments
});

<FlatList
  data={items}
  onViewableItemsChanged={onViewableItemsChanged}
  viewabilityConfig={viewabilityConfig}
  renderItem={({ item, index }) => (
    <VideoCell uri={item.uri} paused={index !== currentIndex} />
  )}
/>;
```

Or drive the window directly, without the hook:

```js
import { CacheManager } from 'react-native-cache-video';

cacheManager.setActiveWindow(urls, currentIndex, {
  ahead: 3,
  behind: 1,
  segmentCount: 2,
});
```

**Window options** (`SetActiveWindowOpts`):

| Option | Type | Meaning |
|---|---|---|
| `ahead` | `number` | how many items past `currentIndex` to warm |
| `behind` | `number` | how many items before it to keep warm |
| `segmentCount` | `number` | for an HLS item, how many leading segments to fetch after the playlist |

### 5. Restart events

The proxy re-binds after a background/foreground cycle. Re-resolve your play URL when it does:

```js
import { useAsyncCache, HLS_CACHING_RESTART } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();

React.useEffect(() => {
  const listener = DeviceEventEmitter.addListener(
    HLS_CACHING_RESTART, // 'RNCV_HLS_CACHING_RESTART'
    (port: number) => {
      setVideoPlayUrlBy(uri);
    }
  );

  return () => {
    listener.remove();
  };
}, [setVideoPlayUrlBy, uri]);

<Video source={{ uri: cachedVideoUrl }} />;
```

### 6. Signed / rotating URLs

Cache identity is derived automatically: the URL's **host + path + non-signing query params**,
with signing parameters stripped before hashing. A re-signed CloudFront URL therefore hits the
same cache entry instead of re-downloading.

Stripped by default: `Expires`, `Signature`, `Key-Pair-Id`, `Policy`, `token`, and any
`X-Amz-*` parameter (prefix match, case-insensitive). Every other query parameter is part of
the identity, so two URLs differing in a real parameter stay distinct entries.

To change this with the Rust core, give **`keyRules`**. They are plain JSON, applied in order, so the core
needs no JavaScript to make a key, and `explainKey` shows what happened:

```ts
<CacheManagerProvider
  config={{
    keyRules: [
      { rule: 'dropParams', params: ['session'] },
      { rule: 'dropHost', hosts: ['cdn1.example.com', 'cdn2.example.com'] },
      { rule: 'replacePathPart', pattern: 'seg-*', with: 'seg' },
    ],
  }}
>

const { key, rule, applied } = await cacheManager.explainKey(url);
```

| Rule | Effect on the key |
|---|---|
| `dropParams` / `keepParams` | query parameters left out / the only ones kept |
| `dropHost` / `keepHost` | the host is left out (when it is one of `hosts`, any when empty) / kept only when it is one of `hosts` |
| `replacePathPart` | a path segment that `pattern` matches in full (`?` one character, `*` any run, 64 characters at most) becomes `with` |

Key rules do not apply to a name a playlist taught the core (a relative line with a query).

The module-wide `setDefaultCacheKeyPolicy({ denylistParams })` still sets the default list of stripped
parameters (`DEFAULT_DENYLIST_PARAMS` has the defaults, and `X-Amz-*` is always stripped). With
`legacyJsProxy: true`, `urlKeyExtractor: (url) => string` still replaces the whole derivation; it must return a
non-empty string for every URL the proxy serves, or that request gets `400`.

## Master playlists

Most real HLS URLs are **master** playlists: the body lists renditions (`#EXT-X-STREAM-INF`)
pointing at *variant* playlists, and the actual `.ts` media is one level further down.

Prefetch descends that ladder. Given a master, it picks the **lowest advertised `BANDWIDTH`**
rendition — the cheapest bet to place before the player has chosen one, and where HLS players
conventionally start before adapting upward — then warms that variant's first `segmentCount`
segments. Descent is exactly one level, guarded so a malformed self-referential ladder
terminates instead of looping.

> Before this landed, a master playlist's rendition URIs were mistaken for media segments, so
> prefetching a typical stream downloaded five small `.m3u8` files and **no video at all**.
> Verified against `https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8`: five variants, of which
> the 240p rung resolves to 64 real `.ts` segments.

A media (non-master) playlist is unaffected — it is used directly, with a single fetch.

## Byte-range status

`main` used to forward the player's `Range` header to origin and read/write at a range-suffixed
path. That regressed, and this release restores it:

| Behaviour | Status |
|---|---|
| `Range` header forwarded to origin | ✅ |
| Response body is the ranged bytes, not the whole file | ✅ |
| Cached at the range-suffixed path (next identical range is a disk hit) | ✅ |
| Origin's status code passed through (`206` instead of a hard-coded `200`) | ✅ |
| `Content-Range` returned to the player | ✅ |
| A **cache hit** on a ranged request answers `206` with `Content-Range` | ✅ see below |

Returning `Content-Range` required a native change: `respond` previously took
`(requestId, code, type, body)` with no header channel on either platform, so no response header
could be returned from JS at all. It now takes an optional fifth `headersJson` argument, which
both platforms parse defensively — a malformed payload costs the headers, never the response.

> **When a ranged hit answers `200`.** The total size seen on the first fetch is saved in the cache
> registry, which is written to disk when the server stops (for example when the app goes to the
> background) or the memory cache is disabled. A segment with no saved total, such as one cached just
> before the app was killed, is served as `200` without `Content-Range`.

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

## Performance and what is not measured

The Rust core and the JavaScript proxy were compared in the same Release build of `example/`, with the
JavaScript thread idle and then busy, on an Android emulator and an iOS simulator of one Mac. Median of 3
repetitions. **These are virtual devices; they say nothing about a phone, and no gain is claimed.**

| measurement (platform, thread) | JavaScript proxy | Rust core |
|---|---|---|
| time to first byte, Android idle (ms) | 32 | 31 |
| time to first byte, iOS idle (ms) | 34 | 17 |
| time to first byte, Android busy (ms) | 20 | 21 |
| time to first byte, iOS busy (ms) | 20 | 19 |
| prefetch, Android idle (segments/s) | 93.8 | 344.8 |
| prefetch, iOS idle (segments/s) | 68.2 | 303 |
| prefetch, Android busy (segments/s) | 214.3 | 555.6 |
| prefetch, iOS busy (segments/s) | 187.5 | **125** |

Where the core is worse (Android busy time to first byte, iOS busy prefetch) the report says so. The two
prefetch runs were not like for like: the JavaScript proxy wrote 3 of 10 segments. The eviction round trip is
about 300 ms with the core, against a 2000 ms timeout before the core applies its own policy. The figures and
their method are in [`docs/baseline/rust-only-perf.md`](docs/baseline/rust-only-perf.md); the cells of the
device matrix are in [`docs/baseline/rust-only-matrix.md`](docs/baseline/rust-only-matrix.md).

**Not measured, or open:**

- Real phones, and the oldest supported systems (iOS 15.1, Android API 24): not run, so those cells are
  `not accepted`.
- The first seek on a large `.mp4` that is not cached waits for the whole download. A ranged read of an
  uncached MP4 held about twice the file size in memory in a measurement on a Mac process (600 MiB became
  1.28 GB); not measured on a device. Keep very large MP4s in mind.
- `prefetch.runInBackground` has no effect: the provider stops the server when the app goes to the
  background.
- Prefetch of a master playlist follows only its first variant, so a separate audio rendition is not cached
  by prefetch.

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
  run. See [`docs/baseline/rust-index-matrix.md`](docs/baseline/rust-index-matrix.md).

## Changelog

The full history is in [`CHANGELOG.md`](CHANGELOG.md). The entries below are kept here for reference.

### 0.6.0 — the Rust core is the default engine, ships in the package, with a secret, private-origin and size limits

- **The Rust core is the default engine** of `configure` and of `<CacheManagerProvider>`. `delegate`, `urlKeyExtractor`, `onAccess`, `onEvict` and custom policy classes are refused with `OPTION_REMOVED` (see [Coming from an earlier version](#coming-from-an-earlier-version)); `legacyJsProxy: true` is the deprecated way back.
- New: `keyRules`, `explainKey`, `dump`, `status`, `cache.protect`, `cache.chooseVictims` with a timeout and a `policy_fallback` event, `cache.onAccessBatch`, and a log ring.
- The package holds the built Rust core: no Rust toolchain is needed.
- With the core, the proxy address holds a secret made at each start, the core refuses private and
  loopback origins, and it limits playlists (8 MiB), files (2 GiB), connections (64) and silence (30 s).
- The JavaScript proxy (`legacyJsProxy`) is unchanged and has no secret.
- Fixes: a range with no end is never kept under the whole file's name; a Rust method called from
  JavaScript with a missing argument no longer ends the iOS app.
- **Upgrade note:** resolve a stored proxy address again; the publish workflow that builds the binaries
  has never run. See `CHANGELOG.md`.

### 0.5.3 — patch: offline crash on Android, error responses no longer cached, eviction fixes

- Android no longer crashes on a status such as 502 or 504, for example when launched offline.
- A non-2xx playlist, segment or video file is never cached; a good cached playlist is served instead.
- `LFUPolicy` no longer evicts the entry being read or a video still downloading.
- Pre-caching works in a bare React Native app.
- **Upgrade note:** rebuild the app (the Android fix is native code). `CacheEntryDiscardReason` has a new
  value, `ORIGIN_STATUS_REJECTED`, and `LFUPolicy(n)` now keeps `n` entries. See `CHANGELOG.md`.

### 0.5.2 — patch: loopback-only proxy, refused methods, safe file names

- No code change is needed in your app, unless a custom `urlKeyExtractor` fails for some URLs. The proxy binds to `127.0.0.1` only and no longer
  advertises over Bonjour (`serviceName` is still accepted and ignored); unsupported methods get 405;
  cached file names are never a raw address.
- **Upgrade note:** videos cached under an unsafe custom `urlKeyExtractor` key download again once.
  An extractor that throws or returns no string for a URL now gets 400 for it.
  See `CHANGELOG.md`.

### 0.5.0 — HLS cache policy, signed-URL caching, list pre-caching, evict-cancel

- **HLS caching for dynamic URLs (CloudFront):** cache identity now strips known signing params
  before hashing (`Expires`, `Signature`, `Key-Pair-Id`, `Policy`, `token`, `X-Amz-*`), folds in
  the **host** (a prior collision risk — only the path used to be hashed), and falls back to the
  original URL if the URL is malformed. Re-signed URLs hit the cache instead of re-downloading.
  Not user-configurable in this release.
- **Cache policy for HLS:** the registry groups an HLS asset (playlist + its segments) into one
  entry with byte totals; `LFUSizePolicy` accounts and evicts whole assets, so segment growth is
  bounded. Segments warmed by the prefetcher are now registered under their owner, so they count
  toward the policy and are cleaned up on evict (previously they were invisible to accounting and
  leaked on eviction). Cached playlists also serve as an offline fallback, rewritten with the live
  proxy port at serve time.
- **Cancel on evict/remove:** in-use assets are pin-refcounted against eviction; a generation guard
  prevents an evicted/removed asset's in-flight download from resurrecting it;
  `removeCachedVideo`/`clearCache` cancel in-flight downloads; all writes go through a verified
  temp→check→promote path; proxy requests always terminate with a response.
- **Origin errors are never cached:** a non-2xx origin response is rejected before promotion and
  its real status is passed through, instead of a 4xx/5xx body being stored as media and later
  served as if it were video.
- **Proxy robustness:** every response body crossing the native bridge is base64-encoded, so a
  plain-text error body can no longer make Android's strict decoder throw and hang the request;
  and the request listener is now a single subscription with an in-flight start guard, so a
  double `enableBridgeServer` can no longer double-dispatch every request.
- **Pre-caching for lists:** `CacheManager.setActiveWindow(urls, currentIndex, opts)` +
  `usePrefetch()` — distance-sorted sliding-window prefetch (`ahead` / `behind` / `segmentCount`),
  HLS items warm the playlist plus the first N segments, items leaving the window are cancelled,
  and prefetch never competes with active playback. Reference wiring in `example/` (`VideoList`).
- **Master-playlist support in prefetch:** a master playlist's renditions are no longer mistaken
  for media segments — prefetch descends one level into the lowest-bandwidth variant and warms
  its real `.ts` segments. See [Master playlists](#master-playlists).
- **Fixed: the proxy served base64 TEXT instead of media.** `Response.send` base64-encodes for the
  native bridge, but media read off disk and playlists from `reverseProxyPlaylist` are *already*
  base64 — so they were encoded twice and every player received text. Bodies that are already
  encoded now go through `sendRaw`. This passed the entire jest suite (double-encoded base64 is
  still valid base64) and was found by curling the running proxy on a simulator.
- **Fixed: a malformed `__hls_origin_url` hung the request forever.** `getOriginURL` threw
  `URIError` on a raw `%`, and a non-URL value reached `react-native-blob-util`, whose promise
  never settled — so no response was ever sent and the player waited indefinitely. Both now answer
  `400 Bad Request` immediately.
- **Byte-range restored, and the native bridge grew a response-header channel.** `Range` is
  forwarded to origin, the ranged variant is cached at its own suffixed path, and the origin's
  `206` + `Content-Range` reach the player. **Native change:** `respond` gained an optional fifth
  `headersJson` argument (`respond(requestId, code, type, body, headersJson?)`) on both platforms
  — a rebuild is required, and any fork that reimplements the TurboModule must add the parameter.
  See [Byte-range status](#byte-range-status) for the one remaining gap.
- **Android proxy can no longer hang on a malformed response.** `Server.respond` previously logged
  and returned when it could not build a response, leaving `serve()` spinning forever on its
  unbounded wait; it now always stores a response, synthesizing a `500` on failure.
- **Upgrade note (soft breaks):** the persisted cache registry is versioned; a pre-0.5.0 registry
  is discarded on first load and orphaned `react-native-cache-video-*` files are swept (one-time
  re-download). Custom `MemoryCachePolicyInterface` / `MemoryCacheDelegate` implementations now
  receive `CacheEntry` values (helpers exported) and the registry `export()` shape changed. The
  documented public API (`useAsyncCache`, `CacheManagerProvider`, policies,
  `preCacheFor` / `preCacheForList`) is unchanged.

### 0.4.0 — New Architecture migration (breaking)

- **Breaking:** drops old-bridge support entirely; requires RN >= 0.76 with the New Architecture (bridgeless) enabled
- Android rewritten in Kotlin (`CacheVideoHttpProxyModule`, `BaseReactPackage`, `Server`), extending the codegen-generated `NativeCacheVideoHttpProxySpec`; events now use `ReactContext.emitDeviceEvent`
- iOS emits events via `RCTCallableJSModules` (bridgeless-safe; the old `bridge.eventDispatcher` path silently dropped events under bridgeless), fixes the generated JSI class name, and removes a `dispatch_sync` deadlock hazard in `start`
- Fixed `respond` requestId type in the TurboModule spec (`number` → `string`, matching the actual runtime value); `respond` tolerates a null content-type from HTTP/2 origins
- Removed the leftover `multiply` example method everywhere
- Tooling: AGP 8 / Kotlin 1.9 / JDK 17 / minSdk 24; builder-bob 0.30; podspec collapsed to the modern `install_modules_dependencies` form
- Example app upgraded to RN 0.76 with `newArchEnabled=true`, Flipper removed, react-native-video v6

### Example app — RN 0.81.6 for Xcode 26.4 (toolchain only; library floor stays 0.76)

The bundled `example/` was bumped from RN 0.76.9 → **0.81.6** so it compiles and runs on **Xcode 26.4 (iOS 26 SDK)**. This does **not** change the library's own minimum (still RN 0.76). Verified building on Xcode 26.4 (iOS) and Gradle 8.14.1 / AGP 8.11 / SDK 36 (Android). Changes, all confined to `example/` plus the library's Android gradle defaults:

- `example/package.json`: RN **0.81.6**, React **19.1.4**, `@react-native-community/cli` **20.2.0**, `@react-native/*` **0.81.6**, `react-native-video` **6.19.2**, Node engine **>= 20.19.4**
- Android: SDK/target **36**, buildTools **36**, NDK **27.1.12297006**, Kotlin **2.1.20**, AGP **8.11.0**, Gradle wrapper **8.14.1**, JSC → `io.github.react-native-community:jsc-android`, `edgeToEdgeEnabled=false`
- Library Android gradle defaults aligned to the same Kotlin/AGP/SDK (minSdk unchanged at 24)
- `example/metro.config.js` rewritten to use `react-native-builder-bob/metro-config`'s `getConfig` — Metro 0.83 (RN 0.81) removed the `metro-config/src/defaults/exclusionList` subpath and the `blacklistRE` option the old hand-rolled config relied on. Run Metro with `--reset-cache` once after the bump.
- **Xcode 26 iOS build workarounds** (in `example/ios/Podfile` `post_install`, applied to pod **and** app targets — RN 0.81 still bundles fmt 11.0.2 + Folly 2024.11.18):
  - `FMT_USE_CONSTEVAL=0` — clang ≥ 20 rejects fmt 11.0's `consteval` format checks (+ source patch of `fmt/base.h`)
  - `FOLLY_CFG_NO_COROUTINES=1` — C++20 coroutines make RCT-Folly `Expected.h` include the unvended `folly/coro/Coroutine.h`
  - `FOLLY_HAVE_CLOCK_GETTIME=1` — the iOS 26 SDK now declares `clockid_t`, which Folly's `portability/Time.h` otherwise redefines

## Known limitations

Current, verified against the code — not a wish list. Open items of the Rust core default are in [Performance and what is not measured](#performance-and-what-is-not-measured).

- **A ranged cache hit answers `200` when the total size was not saved.** See
  [Byte-range status](#byte-range-status).
- **Sliding-window prefetch has not been run on a physical device.** The 2026-07-26 iOS smoke
  symptom (playlists warming, first N segments never landing) *was* root-caused and fixed — see
  [Master playlists](#master-playlists) — and verified end-to-end against a live CDN, but not yet
  on real hardware with `react-native-blob-util` doing the I/O.
- **`react-native-blob-util`'s `.cancel()` fidelity is unverified on real devices.** Cancellation
  is correct at the library's own seam; whether the underlying transfer actually stops is untested
  on hardware.
- **Android error-path behaviour is unverified on hardware** since the base64 fix.

## Known bugs

- [x] Cancel mechanism when cache evicts
- [x] Crash when entering background suddenly
- [x] Every proxy request double-dispatched when the server was started twice
- [x] Plain-text error bodies hanging the Android proxy
- [x] Origin 4xx/5xx bodies cached as if they were media
- [x] Prefetched segments invisible to byte accounting, leaked on evict
- [x] `Utils/util.ts` ↔ `Utils/cacheKeyPolicy.ts` require cycle (Metro warning)

Contributions welcome — please check the open issues for details.

## Contributing

See the [contributing guide](CONTRIBUTING.md) to learn how to contribute to the repository and the development workflow.

## License

MIT

---

Made with [create-react-native-library](https://github.com/callstack/react-native-builder-bob)
