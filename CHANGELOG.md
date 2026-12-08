# Changelog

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
