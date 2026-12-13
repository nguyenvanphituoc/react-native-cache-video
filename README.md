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
- [x] Byte-Range support for segments — see [Byte-range status](docs/hls-and-ranges.md#byte-range-status)
- [x] Debugging: `dump()`, `status()`, `explainKey(url)` and a log ring (`logging.onLog`)

> Every ticked box is covered by the jest suite. Speed figures are of virtual devices only and claim no
> gain: see [Performance and what is not measured](docs/performance.md).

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

**The Rust core is the default engine.** A provider with no `config` runs the Rust core; the JavaScript proxy is kept only behind `config={{ legacyJsProxy: true }}`, which is **deprecated**.
`delegate`, `urlKeyExtractor`, `onAccess`, `onEvict` and custom policy classes are refused with `OPTION_REMOVED`: use `cache.chooseVictims`, `keyRules` and `explainKey`, `cache.onAccessBatch`, the `eviction` event of `logging.onLog`, and `cache.maxVideos` / `cache.maxBytes`. `cache.protect` lists keys that are never evicted.
**Not measured:** nothing is measured on real phones or on the oldest supported systems, so those cells are `not accepted`; no gain is claimed. Full guide: [`docs/migration-rust-core.md`](docs/migration-rust-core.md).
<!-- rust-only:end -->

### Upgrading from 0.7.x

**Breaking:** `react-native-url-polyfill` and `react-native-blob-util` are no longer peer dependencies. The library has its own URL parser and its own file system and download code, on iOS and Android. Remove them from your app if you installed them only for this library (leave them if your app uses them), then run `pod install`. **The package root no longer re-exports `react-native-blob-util`:** an app that imported its names (`ReactNativeBlobUtil`, `fs`, `Encoding`, `FetchBlobResponse`, ...) from `react-native-cache-video` must install `react-native-blob-util` itself and import them from it. Caches written by earlier versions are still found: the cache folders are the same.

## Requirements

**Supported architecture:** New Architecture only (React Native >= 0.76, bridgeless). The old bridge architecture is not supported; use v0.3.x on RN < 0.76 (see [`docs/architecture.md`](docs/architecture.md)).

- Android: Kotlin TurboModule (minSdk 24, JDK 17); iOS: Obj-C++ TurboModule (iOS >= 15.1). The bundled `example/` app is pinned to RN 0.81.6 for Xcode 26.4; the library floor is unchanged (see [`CHANGELOG.md`](CHANGELOG.md)).

## Installation

```sh
npm install react-native-cache-video
# or
yarn add react-native-cache-video
```

The same build is also mirrored to [GitHub Packages](https://github.com/nguyenvanphituoc/react-native-cache-video/packages) as `@nguyenvanphituoc/react-native-cache-video`. npm is the main source; use the mirror only if you need it. GitHub Packages asks for a token with `read:packages`, even for a public package:

```ini
# .npmrc
@nguyenvanphituoc:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}
```

### Use with Expo

The library ships a **custom TurboModule**, so it does **not** run in **Expo Go**. Use an
[Expo Dev Client](https://docs.expo.dev/develop/development-builds/introduction/) with prebuild:

```sh
npx expo install react-native-cache-video react-native-video
```

Add the config plugin to `app.json` / `app.config.js`, then `npx expo prebuild` and `npx expo run:android` (or `run:ios`):

```json
{ "expo": { "plugins": ["react-native-cache-video"] } }
```

The plugin does nothing beyond what the proxy needs, scoped to loopback: on **Android** a
`network-security-config` that permits cleartext **only** to `127.0.0.1` and `localhost` (an existing one
is left untouched, with a warning); on **iOS** an App Transport Security exception for `localhost` /
`127.0.0.1` only (never `NSAllowsArbitraryLoads`). Autolinking is standard. A runnable sample is
[`example-expo/`](./example-expo); the scrolling-list demo (`VideoList`) is only in [`example/`](./example).

### Setup of the Rust core

**You need no Rust toolchain.** The package holds the built core for Android (`armeabi-v7a`,
`arm64-v8a`, `x86`, `x86_64`) and iOS (device and simulator), and the classes of the certificate
verifier it uses. A download is about 14 MB. Without the core in a build, `configure` is refused with `CORE_MISSING`.

In a React Native CLI app (the Expo config plugin does this for an Expo app):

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

  No Maven repository is to be declared; with minification on, the package's own rules keep what the core needs.
- **iOS:** an App Transport Security exception with `NSExceptionAllowsInsecureHTTPLoads` for the
  domains `127.0.0.1` and `localhost` in `Info.plist`; run `pod install`.

**Upgrading from 0.5.x:** an address from `reverseProxyURL` holds this start's secret and port, so an app
that stored a proxy address resolves it again after each start (ask `reverseProxyURL` again; do not store its
answer). Such an address from an earlier version is answered 403.

**Security.** The Rust core listens on loopback only and refuses every request that lacks its secret; the
JavaScript proxy (`legacyJsProxy`) has no authentication. Cached files are not encrypted. See [`docs/security.md`](docs/security.md).

## Usage

[react-native-video](https://github.com/react-native-video/react-native-video.git) plays the address. Run the
[example](example/) folder (one video in detail, and a list). Every option: [`docs/configuration.md`](docs/configuration.md).

### 1. Simple — no provider

No HLS caching here (use the provider). Clear the cache folder via `cacheManager.cacheFolder` from `useProxyCacheManager`.

```js
import { useAsyncCache } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
React.useEffect(() => {
  setVideoPlayUrlBy(uri);
}, [setVideoPlayUrlBy, uri]);

<Video source={{ uri: cachedVideoUrl }} />;
```

### 2. With provider — managed cache and eviction policy

Create a policy once (`useRef`, or a module-level instance) so re-renders don't reset it.

```js
<CacheManagerProvider cachePolicy={policyInstance}>{/* your component */}</CacheManagerProvider>;

// or, the same bound written as the core's own configuration
<CacheManagerProvider config={{ cache: { maxVideos: 5 } }}>{/* your component */}</CacheManagerProvider>;
```

The props `cachePolicy` and `devMode` are in [Provider props](docs/configuration.md#provider-props).

### 3. Size-bounded eviction for HLS — `LFUSizePolicy`

`LFUPolicy` counts *entries*, which is meaningless for HLS: one playlist plus a hundred segments is one video
but a hundred files. `LFUSizePolicy` bounds the cache by **bytes** (the constructor takes **megabytes**) and
evicts an HLS asset as a whole (playlist + every registered segment):

```js
const policy = React.useRef(new LFUSizePolicy(500)).current; // capacity in MB
<CacheManagerProvider cachePolicy={policy}>{children}</CacheManagerProvider>;

// the same bound as the core's own configuration (500 MB, in bytes)
<CacheManagerProvider config={{ cache: { maxBytes: 500 * 1024 * 1024 } }}>{children}</CacheManagerProvider>;
```

With the Rust core, `cachePolicy` is read only when the provider has no `config` and no `rustPlayback`; otherwise set `config.cache`.

### 4. Pre-caching a list while scrolling — `usePrefetch`

`usePrefetch` wires a `FlatList`'s viewability signal into a distance-sorted sliding window. Items entering the
window are warmed; items leaving it are cancelled; prefetch never competes with active playback.

```jsx
const { currentIndex, onViewableItemsChanged, viewabilityConfig } = usePrefetch(urls, {
  ahead: 3, // warm 3 items ahead of the visible one
  behind: 1, // and 1 behind
  segmentCount: 2, // for HLS: playlist + first N segments
});

<FlatList
  data={items}
  onViewableItemsChanged={onViewableItemsChanged}
  viewabilityConfig={viewabilityConfig}
  renderItem={({ item, index }) => <VideoCell uri={item.uri} paused={index !== currentIndex} />}
/>;
```

Without the hook: `cacheManager.setActiveWindow(urls, currentIndex, { ahead: 3, behind: 1, segmentCount: 2 })`.
The options are in [Prefetch window options](docs/configuration.md#prefetch-window-options).

### 5. Restart events

The proxy re-binds after a background/foreground cycle. Re-resolve your play URL when it does:

```js
import { HLS_CACHING_RESTART } from 'react-native-cache-video';

// setVideoPlayUrlBy comes from useAsyncCache(), as in 1.
React.useEffect(() => {
  const listener = DeviceEventEmitter.addListener(
    HLS_CACHING_RESTART, // 'RNCV_HLS_CACHING_RESTART'
    (port: number) => setVideoPlayUrlBy(uri)
  );
  return () => listener.remove();
}, [setVideoPlayUrlBy, uri]);
```

### 6. Signed / rotating URLs

The cache identity is the URL's **host + path + non-signing query params**, so a re-signed CloudFront URL hits
the same cache entry. `Expires`, `Signature`, `Key-Pair-Id`, `Policy`, `token` and `X-Amz-*` are stripped by
default. To change this with the Rust core, give **`keyRules`** (plain JSON, applied in order) and check the
result with `explainKey`:

```ts
<CacheManagerProvider config={{ keyRules: [{ rule: 'dropParams', params: ['session'] }] }}>
const { key, rule, applied } = await cacheManager.explainKey(url);
```

The rules (`dropParams`, `keepParams`, `dropHost`, `keepHost`, `replacePathPart`) are in
[Key rules](docs/configuration.md#key-rules).

### 7. Origin that needs headers (tokens, API keys)

The Rust core calls the origin itself, so your `axios` configuration, interceptors and native HTTP client settings do not apply to it. To send a header to an origin, give **`origin.headers`**: rules by host, applied in order (a later rule wins for the same header name):

```ts
<CacheManagerProvider
  config={{
    origin: {
      headers: [
        { host: 'cdn.example.com', headers: { Authorization: `Bearer ${token}` } },
        { host: '*.example.com', headers: { 'X-Api-Key': key } }, // every name under it, not example.com
      ],
    },
  }}
>
```

Nothing is sent to a host no rule names. When a token changes, call `cacheManager.configure({ origin: { headers } })` again; `headers: []` removes them. The core refuses headers it sets itself (`Range`, `Host`, `Content-Length`, `Connection`, `Accept-Encoding`, ...) and a bad name or value, naming the field.
**Redirects:** the core follows them itself (at most 10) and reads the rules again for the host of each hop, so a header a rule gave is sent only to a host a rule names. A header you put on a rule is not carried to the host an origin redirects to unless a rule names that host too. Not available with `legacyJsProxy`.

## Documentation

[Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) · [Security](docs/security.md) ·
[HLS and byte ranges](docs/hls-and-ranges.md) · [Performance](docs/performance.md) ·
[Known issues](docs/known-issues.md) · [Migration](docs/migration-rust-core.md) · [Changelog](CHANGELOG.md) ·
[Documentation index](docs/README.md)

## Contributing

See the [contributing guide](CONTRIBUTING.md) for the development workflow.

## License

MIT
