# Upgrading from 0.8.1 to 1.0

1.0 has one engine and one configuration. The Rust core downloads, saves and serves every video; JavaScript
only configures it and asks it questions. The JavaScript proxy, its storage, cache policies and prefetch, and
the two older native servers are gone, so **there is no engine to switch back to**. This is a breaking release.

## Staying on 0.8.1

If you cannot move yet, pin the old version, exactly, and commit the lock file:

```sh
npm install --save-exact react-native-cache-video@0.8.1
# or
yarn add --exact react-native-cache-video@0.8.1
```

Then run `pod install` and rebuild the app.

## Your cache

A cache written by 0.8.1 is still served: the core reads the old index or the old registry file once, and takes
in the files no index lists. Nothing is downloaded again, unless the app named its files with the removed `urlKeyExtractor`: those names cannot be
worked out again, so such videos are downloaded once more and the old files leave by the size limit. Going back to 0.8.1 after 1.0 has used the folder was
not tested.

## The one configuration

**The Rust core is the default engine**, and the only one: a provider with no `config` runs the Rust core.
`cache.protect` lists keys that are never evicted.

Everything is set by one object, `CoreConfig`, given to `<CacheManagerProvider config={...}>` or to
`cacheManager.configure(config)`. A provider with no `config` runs the core with its defaults.

```tsx
<CacheManagerProvider
  config={{ cache: { maxVideos: 20 } }}
  onConfigError={(error) => console.warn(error.code, error.field)}
>
```

A refused configuration starts nothing. `onConfigError` is told why (`CONFIG_INVALID`, `OPTION_REMOVED`,
`CORE_MISSING`, `CORE_INIT_FAILED`); without the handler a warning is logged. Every option is in
[`configuration.md`](configuration.md).

## Removed options and their replacements

Any value but `undefined` (also `false` or `null`) is refused with `OPTION_REMOVED`, and the error names it.

| Removed from `config` | Replacement |
|---|---|
| `legacyJsProxy` | nothing: the Rust core is the only engine |
| `delegate` | `cache.chooseVictims(candidates, request)` picks what to drop; the `eviction` and `policy_fallback` events of `logging.onLog` tell what was dropped |
| `urlKeyExtractor` | `keyRules` and `signingParams`; `cacheManager.explainKey(url)` shows the key and the rule that shaped it |
| `onAccess` | `cache.onAccessBatch(batch)`: counts of reads, delivered in batches |
| `onEvict` | the `eviction` event of `logging.onLog`, with `level: 'info'` |

| Removed from `<CacheManagerProvider>` | Replacement |
|---|---|
| `cachePolicy` | `config.cache.maxVideos` or `config.cache.maxBytes` (not both), with `chooseVictims` for your own order |
| `rustPlayback` | nothing: drop the property |
| `devMode` | `config.logging.level` and `config.logging.onLog` |

## Removed exports and members

These are gone from the package:

| Removed | Use instead |
|---|---|
| `FreePolicy`, `LFUPolicy`, `LFUSizePolicy`, the memory cache provider and its guard | `config.cache` |
| `BridgeServer`, the session, file system and HTTP classes, the raw native module | `CacheManagerProvider`, `useProxyCacheManager()`, `useAsyncCache()` |
| `keyFor`, `filePathFor`, `normalizeCacheKey`, `setDefaultCacheKeyPolicy`, `getDefaultCacheKeyPolicy`, `DEFAULT_DENYLIST_PARAMS` (removed) | `cacheManager.explainKey(url)`, `cacheManager.lookup(url)`, `config.signingParams` |
| the pre-cache provider and the JavaScript prefetch window (removed) | `usePrefetch`, `cacheManager.preCacheFor`, `cacheManager.setActiveWindow` |
| removed helpers: `cacheKey`, `hashFileName`, `getOriginURL`, `reverseProxyPlaylist`, `processPlaylistLine`, `lineByReplacingURI`, `absoluteURL`, `absoluteFilePath`, `pathReplaceLast`, `isMediaUrl`, `byteRangeStr`, `hasUnnamedRange`, `isNull` | the core does this work |
| removed `CacheManager` members: `enableMemoryCache`, `disableMemoryCache`, `clearMemoryCache`, `setMemoryCacheDelegate`, `memoryCache`, `sessionTask`, `localFileUrl`, `contain`, `existsFile` | `cacheManager.lookup(url)`, `dump()`, `remove(key)`, `clear()` |

Also gone, with nothing to use instead unless a row above says so:

- exports: `AssetKind`, `AssetStatus`, `BridgeServerInterface`, `CACHE_ENTRY_DISCARDED_EVENT`, `CLOSED_RANGE`,
  `CacheEntry`, `CacheEntryDiscardReason`, `CacheKeyPolicyOptions`, `CallBackHandler`, `FileBucket`,
  `FileInterface`, `FileSystemManager`, `Generation`, `HLS_CONTENT_TYPE`, `HLS_VIDEO_TYPE`, `HttpServer`,
  `MemoryCacheDelegate`, `MemoryCacheInterface`, `MemoryCachePolicyInterface`, `MemoryCacheProvider`,
  `PinCount`, `PreCacheDelegate`, `PreCacheInterface`, `PreCacheProvider`, `PrefetchAwareSessionTask`,
  `PrefetchDistance`, `PrefetchItem`, `PrefetchItemStatus`, `PrefetchWindow`, `RequestInterface`,
  `ResponseInterface`, `SECOND_CHANCE_TO_COUNT`, `SIGNAL_NOT_DOWNLOAD_ACTION`, `SegmentTotalLengthRecord`,
  `SessionTaskInterface`, `SessionTaskOptionsType`, `SimpleSessionProvider`, `TEMP_FILE_SUFFIX`,
  `VIDEO_EXTENSIONS`, `isMemoryCachePolicyInterface`, `isTempCachePath`, `mergeLargerNumber`,
  `mergeWithCustomCondition`, `tempCachePathFor`
- `CacheManager` members: `didEvictHandler`, `fileEncodingFormat`, `getCachedFile` (use `getCachedFileAsync`),
  `holdIndexed`, `onCachingPlaylistSource`, `registerIndexedFile`, `rustPlayback`

## Network

The core has no HTTP client of its own on a phone. Every request to an origin (playback, `preCacheFor`,
prefetch) goes through `NSURLSession` on iOS and OkHttp on Android, so the app's proxy, pinning, App Transport
Security or network security config, and OkHttp interceptors apply. See
[The network your app set up](../README.md#the-network-your-app-set-up).

What an app could notice:

- An `http://` origin is refused (502) unless App Transport Security (iOS) or the network security config
  (Android) allows it. The 0.8.1 server asked origins with the platform's client too.
- The `User-Agent` is the platform's, unless the player or `origin.headers` gives one.
- An OkHttp interceptor of the app that adds credentials adds them to video requests too, on every host.
- A name that resolves to a private address among public ones is refused.

## Behaviour that changed

- **`preCacheFor` and `preCacheForList` resolve when the core accepts the address, not when the download ends.**
  A `getCachedFileAsync` straight after them can still answer `undefined`. Ask again, or use `lookup(url)`,
  until the file is there. An address given before the server is ready is kept and sent when it starts.
- **The video hook waits at most 2 seconds for the server.** After that it plays the origin address. An MP4,
  M4V or MOV that is not cached yet plays from the origin while the core fetches it; a cached one plays from its
  file.
- **`configure` changes only what it names.** 0.8.1 replaced the whole configuration.
- **`removeCachedVideo` and `clearCache` called before the server is ready** wait for it, up to 10 seconds.
- **iOS `inactive`** (Control Center, the app switcher, a system dialog) no longer stops the server.
- **Pre-cached videos not finished when the app goes to the background** are asked for again when it returns.
- **Addresses that differ after `%23`** are now separate videos; one cached by an earlier version is downloaded
  again.
- **Addresses.** `.m3u8`, `.mp4`, `.m4v`, `.mov`, `.webm`, `.avi` and `.wmv` are cached. Any other address plays from the origin with
  `UNSUPPORTED_URL`.
- **Without a provider** the hook returns the origin address and `PROVIDER_MISSING` is warned once.
- **Without the core in the app** the call falls back to the origin with `CORE_MISSING`; rebuild the app.
- **Private hosts** are refused unless you list the exact host in `origin.allowPrivateHosts`.
- **Cache status events** are `MISS` and `STALE-FALLBACK`. No `HIT` is emitted; ask `lookup(url)`. The event's
  `key` has neither the `react-native-cache-video-` prefix nor the file extension that `explainKey(url).key` and
  `lookup(url).key` have. Code that matched events with `keyFor` (removed) uses one of those and cuts both off:
  `key.slice(KEY_PREFIX.length + 1).split('.')[0] === event.key`.
- **Prefetch keeps `prefetch.window` videos of the window it is sent** (3 by default), the nearest first. A hook
  window of 2 ahead and 1 behind is 4 videos, so the farthest one is left out unless you raise
  `prefetch.window`.
- **Three segments of each HLS video** are prefetched unless `prefetch.segmentCount` says otherwise.

## What is new

`prefetch.segmentCount`, `signingParams`, `origin.allowPrivateHosts`, `cacheManager.lookup(url)`,
`cacheManager.playableUrlFor(url)` and `.mov`.

## The core's layout

For contributors: the core is one Rust crate, and every file but `lib.rs` is in one of four folders.

| Folder | Holds | May use |
|---|---|---|
| `rust/src/model` | downloads, index, prefetch, keys, origin policy and guard, the transport port | itself |
| `rust/src/view` | the HTTP answers, playlists and the JSON handed to the app | the model |
| `rust/src/controller` | request handling and the calls from the app | model and view |
| `rust/src/ffi` | the C interface (iOS) and JNI (Android) | the controllers |

`node scripts/lint/rust-mvc.mjs` fails on a dependency that points the other way.

## What is not measured

- Nothing is measured on a real phone; figures are of an iOS simulator or an Android emulator on one Mac.
- The oldest supported iOS and Android systems are not run: no virtual device of them is installed.
- The prefetch of a master playlist follows only its first variant, so a separate audio rendition is not cached
  by prefetch.
- A far seek on a large MP4 that is not cached waits until the download reaches it.
- `prefetch.runInBackground` has no effect: the provider stops the server when the app goes to the background.
- No gain in speed or memory on a device is claimed anywhere in this guide.
