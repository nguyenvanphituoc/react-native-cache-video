# Changelog

## 0.8.1

Patch release. **No change to the public API or to behaviour.**

- **A smaller package.** The type declarations are built from `src/` only. Before, the build also compiled whatever the test files import, so 0.8.0 shipped declaration files for `example/`, `scripts/` and `site/` under `lib/typescript/`. The package now holds 534 files instead of 592, and `lib/typescript/` holds only `src/`. The `types` entry is unchanged.

## 0.8.0

Minor release. **Breaking:** `react-native-url-polyfill` and `react-native-blob-util` are no longer peer dependencies, and the package root no longer re-exports the names of `react-native-blob-util` (`ReactNativeBlobUtil`, `fs`, `Encoding`, `FetchBlobResponse`, ...); see the README ("Upgrading from 0.7.x"). The rest of the public API and the cache folders are unchanged.

- **No more `react-native-url-polyfill`.** The library has its own `URL` and `URLSearchParams` for `http` and `https` addresses. It matches the old polyfill's answers on 298 recorded cases, so cache keys stay the same.
- **No more `react-native-blob-util`.** The native module carries its own file-system methods and, on iOS, a real download on `NSURLSession`, so every download takes one path on both platforms. Moving a file over an existing one now replaces it. Reading a file as `utf8` that is not valid UTF-8 is refused with `FS_FAILED` on both platforms. Playlists that must stay in memory are written to a temporary file, read and removed.
- **`origin.headers`.** The Rust core calls origins itself, so an app's `axios` or HTTP client settings never reach it. `config.origin.headers` is a list of rules by host (`cdn.example.com` or `*.example.com`) that give headers to send; nothing is sent to a host no rule names. The core refuses headers it sets itself (`Range`, `Host`, `Content-Length`, `Connection`, `Accept-Encoding`, ...). A later `configure` replaces the list. Not available with `legacyJsProxy`. The core follows redirects itself and reads the rules again for the host of each hop, so a header a rule gave never goes to a host that no rule names. See the README, section 7.
- **Checked on:** Release builds of `example/` and `example-expo/` on an Android emulator and an iOS 27 simulator (virtual devices only; real phones and the oldest supported systems are `not accepted`). Figures are in `docs/baseline/rust-only-perf.md`.

## 0.7.1

Patch release. **No change to the public API or to behaviour.**

- **Internal refactor.** The TypeScript, Rust, native and test files are split so none is over 300 lines. A check (`scripts/lint/max-lines.mjs`) and a documentation link check (`scripts/lint/doc-links.mjs`) now run in `yarn lint`.
- **GitHub Packages.** The release workflow also publishes the same build to GitHub Packages as `@nguyenvanphituoc/react-native-cache-video`, after the npm publish. npm stays the main source; see the README for the `.npmrc` the mirror needs.
- **Landing page.** A project page is published with GitHub Pages from `site/`.

## 0.7.0

Minor release. **The Rust core is now the default engine**, so an app that passes `delegate`, `urlKeyExtractor`, `onAccess`, `onEvict` or a custom policy class gets `OPTION_REMOVED` unless it sets `legacyJsProxy: true` (deprecated); see `docs/migration-rust-core.md`. An app that stores a proxy address must also resolve it again (see the upgrade note). The JavaScript proxy has no secret and no authentication; the core has a secret of each start.

<!-- rust-only:start -->
### The Rust core is the default engine

**The Rust core is the default engine** of `configure` and of `<CacheManagerProvider config={...}>`. The JavaScript proxy stays only behind `legacyJsProxy: true`, which is deprecated.

**Removed options.** These are refused with the error code `OPTION_REMOVED` (the migration guide is `docs/migration-rust-core.md`): `delegate` (use `cache.chooseVictims`, and the `eviction` and `policy_fallback` events of `logging.onLog`), `urlKeyExtractor` (use `keyRules` and `explainKey`), `onAccess` (use `cache.onAccessBatch`) and `onEvict` (use the `eviction` event of `logging.onLog`). The `FreePolicy`, `LFUPolicy` and `LFUSizePolicy` classes become `cache.maxVideos` or `cache.maxBytes`. `legacyJsProxy: true` keeps the old options.

**Protect list.** `cache.protect` is a list of keys, spelled as `dump` lists them (and as `explainKey` answers), that the core never evicts: not offered to `chooseVictims`, not deleted by its reply, not deleted by the built-in policy. A key that is not cached is ignored; when every cached video is protected nothing is evicted and the log says `eviction_all_protected`; at most 10000 keys; a later `configure` replaces the list. A video just read or added, or in use, is still never offered to the policy.

**Provider default.** A provider with no `config` runs the Rust core (since round 2 of this change; before it, a provider with no `config` served with the JavaScript proxy). `rustPlayback` given explicitly keeps its older behaviour and `config: { legacyJsProxy: true }` asks for the JavaScript proxy. `reverseProxyURL` gives a core address to an HLS playlist and, with the core, to an `.mp4` or `.m4v` address (the fragment dropped, the query kept); any other address stays `UNSUPPORTED_URL`. The app's state reaches the core through `CacheManager.reportAppState`, which the provider calls at each change; the provider still stops the server when the app goes to the background, so `prefetch.runInBackground` has no effect there.

**Not measured.** Nothing is measured on a real phone (real phones) or on the oldest supported systems: no virtual device of an older system is installed, so those cells are `not accepted`; the first seek on a large MP4 that is not cached, which waits for the whole download, is not measured; a figure of speed is of a virtual device and is in `docs/baseline/rust-only-perf.md`, where a cell that could not be run is `not accepted` with its reason and where a figure at which the core is slower than the JavaScript proxy is stated as it is. No gain is claimed here.
<!-- rust-only:end -->

### The cache index of the Rust core

**The cache index covers one of four modes.** With `rustPlayback` on, no `urlKeyExtractor` and one of the built-in policies (`FreePolicy`, `LFUPolicy`, `LFUSizePolicy`) the core keeps the index and evicts. The other three modes keep the JavaScript registry with today's failure modes (it is written only when the server stops, a crash loses it, and eviction waits while JavaScript is busy): the default proxy, a custom `MemoryCachePolicyInterface` or `MemoryCacheDelegate`, and `rustPlayback` on with a `urlKeyExtractor`. The old registry file is left untouched: the core never writes it.

- **One index, written atomically, decides what is cached (index mode).** After a process killed in the middle of a download, the next start removes the part file and the index lists the files that are on disk.
- **The count limit of `LFUPolicy` and the size limit of `LFUSizePolicy` hold while JavaScript is busy or paused (index mode).** A video being played or downloaded is not evicted.
- **The first start carries the old registry over once**, byte-range totals included, so no cached video downloads again; a removed video does not come back.
- **MP4 and prefetch files register with the index** after a verified write and are evicted with it. If the index cannot start, that start uses the JavaScript registry and says so (`RNCV_CACHE_INDEX_NOTICE`, `index-mode`).
- **Known gaps:** an MP4 played straight from its local path is not counted as an access; `getCachedFile()` returns `undefined` in the index mode (`getCachedFileAsync()` answers from disk); no `HIT` status is emitted today; `removeCachedVideo` and `clearCache` reject with `CACHE_INDEX_UNAVAILABLE` while the index is stopped. Loose files (a lost or damaged index, files the default proxy wrote while the option was off) are never counted or evicted by a count limit, only by a size limit, `removeCachedVideo` or `clearCache`. Index work grows with the square of the file count (about 26 s for 10000 files), so keep a cache to a few thousand files; `clearCache` leaves unlisted files.
- **Not compared:** REQ-021, REQ-043 and REQ-050 are text outside the repository and were never compared with what was built. The open items of the Rust core release stay open (the revocation-list address on Android, no secret on the JavaScript proxy, the playlist with a byte-order mark, the publish workflow that never ran).
- **Observed** in Release builds of both example apps on an iOS simulator and an Android emulator; not on the oldest supported systems or on real phones (`docs/baseline/rust-index-matrix.md`).

### Changes

- **Breaking: `HttpProxy` and `CacheVideoHttpProxy` are no longer exported from the package root.** They were the raw native seam. Use `CacheManagerProvider`, `useProxyCacheManager()` and the hooks; `BridgeServer` is still exported. The native module is now reached through one file, `src/Libs/nativeProxy.ts`, and `yarn lint` runs `scripts/lint/native-seam.mjs`, which fails when code outside `src/Libs/` (the example apps included) imports it.
- **The Rust core ships inside the package.** The built core for Android (four processor types) and iOS (device and simulator) and the classes of its certificate verifier are in the package, so a consumer needs no Rust toolchain and declares no Maven repository. The Expo config plugin no longer edits the root `build.gradle`. With no `config` the provider now runs the core.
- **A secret of each start (option on, no `urlKeyExtractor`).** The proxy address holds a 128-bit secret and the core answers 403, before any fetch or read, to a request without exactly that secret. An address built by hand from `getServerState().port` is refused; use `cacheManager.reverseProxyURL`, which gained an optional third parameter, the secret. A restart makes a new secret; the cached file keeps its name.
- **Private origins are refused.** The core answers 403 to an origin that is a private, loopback, link-local or carrier address, `localhost`, a name whose lookup gives one, or a redirect to one.
- **Limits.** One playlist: 8 MiB. One file: 2 GiB. Connections served at once: 64, the next waits. An origin silent for 30 s: 502. Total cache size is the job of `cachePolicy`, not of the core.
- **Android Release builds with minification** keep what the core needs (`consumer-rules.pro`).

### Fixes

- **A range with no end is never kept under the whole file's name.** `bytes=0-`, `bytes=-500`, several ranges and unreadable ones answered 206 by the origin are passed to the player and not stored; before, the part could be kept as the file. A range with both ends is still kept as its own part.
- **A Rust method called from JavaScript with a missing argument no longer ends the iOS app.** The promise is rejected.

### Upgrade note

An app that stored a proxy address resolves it again after each start: with the option on the address holds the secret and port of that start. Rebuild the app: the core and the native modules changed. The publish workflow that builds the binaries from the release tag has never run.

## 0.5.3

Patch release. No code change is needed in your app, unless it handles every `CacheEntryDiscardReason` value. Rebuild the app: one fix is in native Android code (see the upgrade note).

### Fixes

- **Android no longer crashes on a status such as 502 or 504.** The proxy answers 502 when the origin is unreachable and nothing is cached, so launching offline could kill the app. Any three-digit status is now sent as given; anything else gets 500 `RESPOND_FAILED`. iOS already sent such codes.
- **A playlist error page is no longer cached.** When the origin answered a playlist request with a non-2xx status, the error page was stored as the playlist, replacing a good copy, and could be served with status 200 while offline. The proxy now stores nothing, serves the cached copy if there is one, and otherwise answers with the origin's status.
- **HLS prefetch ignores error responses too.** A non-2xx playlist, variant playlist or segment is not stored, and an error page is no longer read as a list of segments.
- **A video error page is no longer cached.** When the origin answered an mp4 or other video file pre-cache with a non-2xx status, the error body was stored as the video, replacing a good copy, and could later be played from cache. It is now discarded, and `RNCV_CACHE_ENTRY_DISCARDED` reports the new reason `ORIGIN_STATUS_REJECTED`.
- **Pre-caching works in a bare React Native app.** `preCacheFor` and `preCacheForList` built addresses with the global `URL`, which in React Native adds a `/` at the end. Videos were requested from the wrong address and not found in the cache afterwards, and `preCacheForList` took a playlist for a video file. Expo apps were not affected.
- **A full `LFUPolicy` cache no longer deletes what is being read.** Looking up the newest entry of a full cache could evict it and delete its files, so a cached playlist was missing just when it was needed, and registering the same URL again could remove the file just written. The policy now evicts only when the cache would exceed its capacity, and never the entry being read or added.
- **`LFUPolicy` no longer evicts a video while it is downloading.** A video could be removed while one of its segments was in flight, leaving that segment file on disk until `clearCache()`. The policy now passes over such a video, so the cache can stay above its capacity until a later read or insert. Segments fetched ahead by prefetch and playlists being fetched are protected too, under `LFUSizePolicy` as well.

### Upgrade note

`CacheEntryDiscardReason` has a new value, `ORIGIN_STATUS_REJECTED`. Code that handles every value of this type needs a case for it. Error bodies stored by an earlier version are not removed.

`LFUPolicy(n)` now keeps `n` entries; before, a read could cut it to `n - 1`, so disk use can be a little higher.

The Android crash fix is in native code, so it needs a new app build. An over-the-air JavaScript update does not include it.

## 0.5.2

Patch release. No code change is needed in your app, unless a custom `urlKeyExtractor` fails for some URLs (see the upgrade note).

### Fixes

- **Local proxy is loopback only.** The Android and iOS proxy binds to `127.0.0.1` only and no longer advertises over Bonjour. The `serviceName` option is still accepted and ignored.
- **Unexpected requests are refused.** Android answers methods other than GET and HEAD with 405, serves one waiter per request, and answers waiting requests with 503 when the proxy stops (iOS stop also answers 503). The JS bridge server answers 405 when no handler matches.
- **A provider re-render no longer stops the proxy.** `CacheManagerProvider` built a new cache manager on every render, and in dev mode (the default) each one stopped the running server while the state still said `ready`, so playback stalled after the first re-render. The manager is now built once per mounted provider.
- **`cachePolicy` is optional again.** A `CacheManagerProvider` mounted without `cachePolicy` threw a TypeError, because `isMemoryCachePolicyInterface(undefined)` threw instead of answering `false`. The guard now returns a plain `true` or `false` for any value.
- **Cache file names are always safe.** A cached file name is never a raw address; unsafe output from a custom `urlKeyExtractor` is hashed, and a request whose key cannot be derived gets 400.
- **Cached segments are served quickly.** A cached file was read from disk in 4 KB pieces with a pause between each, which on iOS could take longer than the player waits, so a reopened video stayed blank. It is now read in one call.
- **Escapes in an origin address are kept.** The proxy decoded the address one time too many, so `%25`, `%20` or `%26` were altered before the fetch, and an address with `%25` got 400.

### Upgrade note

Videos cached under an unsafe custom `urlKeyExtractor` key download again once after upgrading, because their file name changes. Default keys are unaffected, except for an address containing `%25` followed by two hex digits, which downloads again once. For addresses with escapes, the proxy now gives a custom `urlKeyExtractor` the original address, as pre-caching already did, so those may download again once too.

A custom `urlKeyExtractor` must return a non-empty string for every URL the proxy serves, including HLS segments. If it throws or returns anything else, the proxy now answers 400 and that video does not play; 0.5.1 still played it. For URLs your rule does not cover, return a value that is unique to the URL, such as the URL itself.

## 0.5.0

HLS cache policy, signed-URL caching, list pre-caching, evict-cancel.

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
  its real `.ts` segments. See [Master playlists](docs/hls-and-ranges.md#master-playlists).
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
  See [Byte-range status](docs/hls-and-ranges.md#byte-range-status) for the one remaining gap.
- **Android proxy can no longer hang on a malformed response.** `Server.respond` previously logged
  and returned when it could not build a response, leaving `serve()` spinning forever on its
  unbounded wait; it now always stores a response, synthesizing a `500` on failure.
- **Upgrade note (soft breaks):** the persisted cache registry is versioned; a pre-0.5.0 registry
  is discarded on first load and orphaned `react-native-cache-video-*` files are swept (one-time
  re-download). Custom `MemoryCachePolicyInterface` / `MemoryCacheDelegate` implementations now
  receive `CacheEntry` values (helpers exported) and the registry `export()` shape changed. The
  documented public API (`useAsyncCache`, `CacheManagerProvider`, policies,
  `preCacheFor` / `preCacheForList`) is unchanged.

## 0.4.0

New Architecture migration (breaking).

- **Breaking:** drops old-bridge support entirely; requires RN >= 0.76 with the New Architecture (bridgeless) enabled
- Android rewritten in Kotlin (`CacheVideoHttpProxyModule`, `BaseReactPackage`, `Server`), extending the codegen-generated `NativeCacheVideoHttpProxySpec`; events now use `ReactContext.emitDeviceEvent`
- iOS emits events via `RCTCallableJSModules` (bridgeless-safe; the old `bridge.eventDispatcher` path silently dropped events under bridgeless), fixes the generated JSI class name, and removes a `dispatch_sync` deadlock hazard in `start`
- Fixed `respond` requestId type in the TurboModule spec (`number` → `string`, matching the actual runtime value); `respond` tolerates a null content-type from HTTP/2 origins
- Removed the leftover `multiply` example method everywhere
- Tooling: AGP 8 / Kotlin 1.9 / JDK 17 / minSdk 24; builder-bob 0.30; podspec collapsed to the modern `install_modules_dependencies` form
- Example app upgraded to RN 0.76 with `newArchEnabled=true`, Flipper removed, react-native-video v6

## Example app: RN 0.81.6 for Xcode 26.4

Toolchain only; the library floor stays 0.76.

The bundled `example/` was bumped from RN 0.76.9 → **0.81.6** so it compiles and runs on **Xcode 26.4 (iOS 26 SDK)**. This does **not** change the library's own minimum (still RN 0.76). Verified building on Xcode 26.4 (iOS) and Gradle 8.14.1 / AGP 8.11 / SDK 36 (Android). Changes, all confined to `example/` plus the library's Android gradle defaults:

- `example/package.json`: RN **0.81.6**, React **19.1.4**, `@react-native-community/cli` **20.2.0**, `@react-native/*` **0.81.6**, `react-native-video` **6.19.2**, Node engine **>= 20.19.4**
- Android: SDK/target **36**, buildTools **36**, NDK **27.1.12297006**, Kotlin **2.1.20**, AGP **8.11.0**, Gradle wrapper **8.14.1**, JSC → `io.github.react-native-community:jsc-android`, `edgeToEdgeEnabled=false`
- Library Android gradle defaults aligned to the same Kotlin/AGP/SDK (minSdk unchanged at 24)
- `example/metro.config.js` rewritten to use `react-native-builder-bob/metro-config`'s `getConfig` — Metro 0.83 (RN 0.81) removed the `metro-config/src/defaults/exclusionList` subpath and the `blacklistRE` option the old hand-rolled config relied on. Run Metro with `--reset-cache` once after the bump.
- **Xcode 26 iOS build workarounds** (in `example/ios/Podfile` `post_install`, applied to pod **and** app targets — RN 0.81 still bundles fmt 11.0.2 + Folly 2024.11.18):
  - `FMT_USE_CONSTEVAL=0` — clang ≥ 20 rejects fmt 11.0's `consteval` format checks (+ source patch of `fmt/base.h`)
  - `FOLLY_CFG_NO_COROUTINES=1` — C++20 coroutines make RCT-Folly `Expected.h` include the unvended `folly/coro/Coroutine.h`
  - `FOLLY_HAVE_CLOCK_GETTIME=1` — the iOS 26 SDK now declares `clockid_t`, which Folly's `portability/Time.h` otherwise redefines
