# react-native-cache-video

Cache video for React Native: HLS and MP4 played through a small server on `127.0.0.1` inside your app.
**The server is a Rust core**: it downloads, verifies, saves and serves the video without
JavaScript on the data path, while **you keep the policy**: what is evicted, what a cache key is, and what
is logged. There is one engine and **one configuration**.

- [x] Download and read `.m3u8`, `.mp4`, `.m4v`, `.mov`, `.webm`, `.avi` and `.wmv` video from cache
- [x] Cache policy for video, by number of videos or by bytes, with your own `chooseVictims`
- [x] Cache policy for HLS — a playlist and its segments are evicted together
- [x] HLS caching for dynamic URLs (CloudFront-signed and similar), with `signingParams` and declarative `keyRules`
- [x] Pre-caching for a list / while scrolling
- [x] Byte ranges, also while the file is still downloading — see [Byte-range status](docs/hls-and-ranges.md#byte-range-status)
- [x] Debugging: `lookup(url)`, `dump()`, `status()`, `explainKey(url)` and a log ring (`logging.onLog`)

> Every ticked box is covered by the jest suite or the core's tests. No speed or memory gain on a device is
> claimed: see [Performance and what is not measured](docs/performance.md).

**Upgrading from 0.8.1 is a breaking change.** To stay on it, pin it exactly:
`npm install --save-exact react-native-cache-video@0.8.1`. See [Upgrading from 0.8.1](#upgrading-from-081).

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

Then resolve a playable address and give it to your player. The hook waits for a starting server, at most
2 seconds; after a restart, ask again (see [Restart events](#5-restart-events)):

```tsx
import { useAsyncCache } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
React.useEffect(() => {
  setVideoPlayUrlBy(videoUrl);
}, [setVideoPlayUrlBy, videoUrl]);

<Video source={{ uri: cachedVideoUrl }} />;
```

`cacheManager.reverseProxyURL(url)` (from `useProxyCacheManager()`) gives the proxy address directly; for a video
file that is already cached, `cacheManager.playableUrlFor(url)` gives the file, as the hook does.

A `config` that is refused starts nothing: no server. `onConfigError` says why.

### Upgrading from 0.8.1

<!-- rust-only:start -->
**Breaking. The Rust core is the default engine**, and now the only one: a provider with no `config` runs the Rust core. The JavaScript proxy and the older native servers are gone.

- **Removed, refused with `OPTION_REMOVED`:** `legacyJsProxy`, `delegate`, `urlKeyExtractor`, `onAccess`, `onEvict` in `config`, and the `cachePolicy`, `rustPlayback` and `devMode` properties of the provider. Use `cache.chooseVictims`, `keyRules` and `explainKey`, `cache.onAccessBatch`, the `eviction` event of `logging.onLog`, and `cache.maxVideos` / `cache.maxBytes`. `cache.protect` lists keys that are never evicted.
- **Removed from the package:** the `FreePolicy`, `LFUPolicy`, `LFUSizePolicy` and `BridgeServer` classes and the JavaScript cache and download helpers.
- **Changed:** `preCacheFor` resolves when the core accepts the address, not when the download ends.
- **Your cache is kept:** what 0.8.1 wrote is still served.
- **Not measured:** nothing is measured on real phones or on the oldest supported systems, and no gain is claimed.
<!-- rust-only:end -->

The full list is in the [migration guide](docs/migration-rust-core.md). To stay on the old version, pin it:

```sh
npm install --save-exact react-native-cache-video@0.8.1
# or
yarn add --exact react-native-cache-video@0.8.1
```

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
`arm64-v8a`, `x86`, `x86_64`) and iOS (device and simulator). Without the core in a build, `configure` is refused with `CORE_MISSING`.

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

**Security.** The Rust core listens on loopback only and refuses every request that lacks its secret. It also
refuses private origins, except the hosts you list in `origin.allowPrivateHosts`. Cached files are not
encrypted. See [`docs/security.md`](docs/security.md).

**Network.** The core has no HTTP client of its own on a phone: every request to an origin, for playback and
prefetch alike, goes through the platform's network stack, so what your app has set there applies. See
[The network your app set up](#the-network-your-app-set-up).

**How the core is laid out** (contributors): `rust/src/model`, `rust/src/view`, `rust/src/controller` and
`rust/src/ffi`, see [`docs/architecture.md`](docs/architecture.md#the-cores-layout).

## Usage

[react-native-video](https://github.com/react-native-video/react-native-video.git) plays the address. Run the
[example](example/) folder (one video in detail, and a list). Every option: [`docs/configuration.md`](docs/configuration.md).

### 1. One video — `useAsyncCache`

Call it under a `CacheManagerProvider`. Without one it gives back the origin address, warns `PROVIDER_MISSING`
and caches nothing. Empty the cache with `cacheManager.clearCache()` from `useProxyCacheManager`.

```js
import { useAsyncCache } from 'react-native-cache-video';

const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
React.useEffect(() => {
  setVideoPlayUrlBy(uri);
}, [setVideoPlayUrlBy, uri]);

<Video source={{ uri: cachedVideoUrl }} />;
```

### 2. With provider — a bounded cache

```js
<CacheManagerProvider config={{ cache: { maxVideos: 5 } }}>{/* your component */}</CacheManagerProvider>;
```

`config`, `onConfigError` and `children` are the [provider properties](docs/configuration.md#provider-properties).
The provider applies `config` when it mounts and again, as a whole, when the property changes.

### 3. Size-bounded eviction for HLS — `maxBytes`

`maxVideos` counts entries; `maxBytes` bounds what the cache holds. A playlist and its segments are counted
together and evicted together, but an HLS video can be more than one entry: a master playlist and each variant
played count as separate entries. With a small `maxVideos`, an adaptive video you watched recently can already
have stopped playing offline, so raise the number or use `maxBytes`.

```js
// 500 MB, in bytes
<CacheManagerProvider config={{ cache: { maxBytes: 500 * 1024 * 1024 } }}>{children}</CacheManagerProvider>;
```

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
The options are in [Prefetch window options](docs/configuration.md#prefetch-window-options). Keep `urls` the same
array between renders. The core keeps `prefetch.window` videos of the window it is sent (3 by default), the nearest
first, so raise it to keep the 5 videos this example asks for: `config={{ prefetch: { window: 5 } }}`.

`preCacheFor` and `preCacheForList` resolve when the core accepts the address, not when the download ends. Ask
`cacheManager.lookup(url)` or `getCachedFileAsync(url)` for what is there.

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
default (`signingParams` sets that list). To change the key further, give **`keyRules`** (plain JSON, applied in
order) and check the result with `explainKey`:

```ts
<CacheManagerProvider config={{ keyRules: [{ rule: 'dropParams', params: ['session'] }] }}>
const { key, rule, applied } = await cacheManager.explainKey(url);
```

The rules (`dropParams`, `keepParams`, `dropHost`, `keepHost`, `replacePathPart`) are in
[Key rules](docs/configuration.md#key-rules).

### 7. Origin that needs headers (tokens, API keys)

The core asks the origin from native code, so your `axios` configuration and JavaScript interceptors do not apply to it. To send a header to an origin, give **`origin.headers`**: rules by host, applied in order (a later rule wins for the same header name):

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

Nothing is sent to a host no rule names. When a token changes, call `cacheManager.configure({ origin: { headers } })` again: only the options you name change, and `headers: []` removes them. The core refuses headers it sets itself (`Range`, `Host`, `Content-Length`, `Connection`, `Accept-Encoding`, ...) and a bad name or value, naming the field.
**Redirects:** the core follows them itself (at most 10) and reads the rules again for the host of each hop, so a header a rule gave is sent only to a host a rule names. A header you put on a rule is not carried to the host an origin redirects to unless a rule names that host too.

## The network your app set up

Requests to origins are made by `NSURLSession` on iOS and by OkHttp on Android:

| Your app's setting | iOS | Android |
|---|---|---|
| System proxy and PAC | applies | applies |
| Certificate pinning | `NSPinnedDomains` | `network_security_config` pins, and the `CertificatePinner` of your `OkHttpClientFactory` |
| Cleartext `http://` origins | App Transport Security: refused without an exception | network security config: refused unless it allows the host |
| Interceptors and DNS of your `OkHttpClientFactory` | - | apply |
| Your own `NSURLSessionConfiguration` | `RNCVSetURLSessionConfigurationProvider` | - |

A refused request is answered 502 to the player. The core still decides which addresses may be asked, which
headers of `origin.headers` go to which host, and follows redirects itself. It sets no `User-Agent`: the
platform's own is sent, unless the player or `origin.headers` gives one. No cookie is kept or sent unless your
`OkHttpClientFactory` or your session configuration turns that on.

On Android the client is made from React Native's `OkHttpClientProvider.createClient(context)`, once, at the
first request: set your factory in `Application.onCreate`. On iOS, React Native's
`RCTSetCustomNSURLSessionConfigurationProvider` has no getter, so give the library the same block:

```objc
#import <react-native-cache-video/RNCVOriginSession.h>
// With `use_frameworks!`: <react_native_cache_video/RNCVOriginSession.h>

RNCVSetURLSessionConfigurationProvider(^{
  return NSURLSessionConfiguration.defaultSessionConfiguration; // your settings here
});
```

## Documentation

[Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) · [Security](docs/security.md) ·
[HLS and byte ranges](docs/hls-and-ranges.md) · [Performance](docs/performance.md) ·
[Known issues](docs/known-issues.md) · [Migration](docs/migration-rust-core.md) · [Changelog](CHANGELOG.md) ·
[Documentation index](docs/README.md)

## Contributing

See the [contributing guide](CONTRIBUTING.md) for the development workflow.

## License

MIT
