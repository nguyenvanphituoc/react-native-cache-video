# Configuration

Every option of `CoreConfig`, the typed calls on the cache manager, and the key rules that decide a cache key.

There is one configuration: one object, `CoreConfig`, given to `<CacheManagerProvider config={...}>` or to
`cacheManager.configure(config)`.

A `configure` call changes **only the options it names**; every other option stays as it was. A list is replaced
as a whole, so `[]` empties it, and giving `cache.maxVideos` drops `cache.maxBytes` (and the other way round). A
handler (`onLog`, `onAccessBatch`, `chooseVictims`) cannot be removed this way: change the provider's `config`,
which replaces the whole configuration. A refused call leaves the configuration in force.

```ts
const config: CoreConfig = {
  cache: {
    maxVideos: 20, // or maxBytes, not both
    chooseVictims: (candidates, request) => [candidates[0].key], // optional, may return a promise
    onAccessBatch: (batch) => {}, // [{ key, count }]
    protect: [], // keys as dump() lists them
  },
  prefetch: { window: 3, concurrency: 1, runInBackground: true, segmentCount: 3 },
  keyRules: [{ rule: 'dropParams', params: ['session'] }],
  signingParams: ['sig', 'expires'],
  origin: {
    headers: [{ host: 'cdn.example.com', headers: { Authorization: 'Bearer ...' } }],
    allowPrivateHosts: ['192.168.1.20'],
  },
  logging: { level: 'info', ringSize: 256, evictionTimeoutMs: 2000, onLog },
  clear: { onStart: false },
};
```

| Option | Meaning | Default |
|---|---|---|
| `cache.maxVideos` | the limit in videos the core enforces by itself (a whole number from 1; not with `cache.maxBytes`) | no limit |
| `cache.maxBytes` | the limit in bytes | no limit |
| `cache.chooseVictims` | picks the videos to drop; gets the candidates (least recently used first) and the request | the core's own policy |
| `cache.onAccessBatch` | counts of reads, delivered in batches | off |
| `cache.protect` | keys never evicted (at most 10000; a later `configure` replaces the list). When every video is protected nothing is evicted and the log says `eviction_all_protected` | `[]` |
| `prefetch.window` | videos kept warm, 0 to 1000; of the window it is sent the core keeps the nearest ones up to this number | 3 |
| `prefetch.concurrency` | videos downloading at once, 1 to 16 (the files of one video go up to four at a time) | 1 |
| `prefetch.runInBackground` | **no effect today**: the provider stops the server in the background | `true` |
| `prefetch.segmentCount` | segments fetched of each HLS video, a whole number from 0 | 3 |
| `keyRules` | what makes a cache key, as JSON rules applied in order, see [Key rules](#key-rules) | none |
| `signingParams` | query parameters left out of every cache key, in place of the default ones; an empty list gives the default ones | see [Key rules](#key-rules) |
| `origin.headers` | headers the core sends to an origin, by host: `[{ host: 'cdn.example.com' \| '*.example.com', headers: { Name: 'value' } }]`, applied in order; nothing is sent to a host no rule names; a header the core sets itself (`Range`, `Host`, ...) is refused; a later `configure` replaces the list | none |
| `origin.allowPrivateHosts` | hosts that may be asked although their address is private or loopback. Each is one exact host: no wildcard, scheme, port or path. Checked at every redirect | none |
| `logging.level` | `off`, `error`, `warn`, `info`, `debug` | `off` |
| `logging.ringSize` | events kept between polls, 1 to 10000; a lost-events counter says when it overflowed | 256 |
| `logging.evictionTimeoutMs` | how long the core waits for `chooseVictims`, 1 to 60000; after it the core applies its own policy and logs `policy_fallback` | 2000 |
| `logging.onLog` | receives each event; signed query values are hidden | none |
| `clear.onStart` | empty the cache when the core starts | `false` |

What `cache.maxVideos` counts as a video is a cached `.mp4`, `.m4v`, `.mov`, `.webm`, `.avi` or `.wmv` file, or a playlist with its
segments. For HLS, a master playlist and each variant played count as separate entries (a separate audio rendition
too), and each is evicted by itself: an adaptive video takes two places or more. `cache.maxBytes` does not depend
on that count.

A value the checks refuse is `CONFIG_INVALID` naming the field, and the configuration in force stays. An option
of an earlier version is `OPTION_REMOVED`; see the [migration guide](migration-rust-core.md).

## Calls on the manager

Get it with `useProxyCacheManager()`. The typed calls reject with a stable code (`NOT_CONFIGURED`,
`INVALID_ARGUMENT`, `CORE_REFUSED`) and never crash the app on a wrong value.

| Call | What it does |
|---|---|
| `configure(config)` | validates and applies the configuration (`CONFIG_INVALID`, `OPTION_REMOVED`, `CORE_MISSING`, `CORE_INIT_FAILED`) |
| `lookup(url)` | whether the video is cached, under the key playback gives it: `{ key, cached, path?, bytes? }`. `cached` is about the main file: for HLS the playlist, not every segment. Needs the server running |
| `playableUrlFor(url)` | what the video hook plays: waits for the server at most 2 seconds; the loopback address of a playlist, the cached file of a video, else the origin address |
| `reverseProxyURL(url)` | the player address: `.m3u8`, `.mp4`, `.m4v`, `.mov`, `.webm`, `.avi` and `.wmv` (fragment dropped, query kept). Anything else is the address itself with an `UNSUPPORTED_URL` warning; a build without the core warns `CORE_MISSING` |
| `preCacheFor(url)`, `preCacheForList(urls)` | ask the core to download; resolve when it accepts the address, not when the download ends |
| `getCachedFileAsync(url)` | the path of the cached main file, or `undefined` |
| `removeCachedVideo(url)` | deletes the video of that address |
| `clearCache()` | deletes every cached video |
| `setActiveWindow(urls, index, opts)` | what `usePrefetch` calls as a list scrolls |
| `dump()` | every cached video: `key`, `size`, `files`, `count`, `lastAccess`, `loose` |
| `status()` | policy, capacity, entries, files, bytes, and the state of prefetch |
| `explainKey(url)` | the key of an address and the rule that shaped it |
| `prefetch(urls)`, `remove(key)`, `clear()` | warm, drop one video, empty the cache |
| `reportAppState('active' \| 'background')` | tells the core the app state (the provider calls it) |

The `RNCV_CACHE_STATUS` event (`{ key, status }`) names a playlist by a shorter key than these calls: it has
neither the `react-native-cache-video-` prefix nor the file extension. To match it with `explainKey` or `lookup`:

```ts
const { key } = await cacheManager.explainKey(url);
const sameVideo = key.slice(KEY_PREFIX.length + 1).split('.')[0] === event.key;
```

## Key rules

The cache key is derived from the URL's **host + path + non-signing query params**, so a re-signed CloudFront
URL hits the same cache entry instead of downloading again. Playback, prefetch, `lookup` and removal use the
same key.

Left out by default: `Expires`, `Signature`, `Key-Pair-Id`, `Policy`, `token`, and always any `X-Amz-*`
parameter. Every other query parameter is part of the key. `signingParams` replaces the first five names with
your own list.

For more, give **`keyRules`**. They are plain JSON, applied in order, and `explainKey` shows what happened:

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

## Provider properties

| Property | Type | Meaning |
|---|---|---|
| `config` | `CoreConfig` | the configuration above; optional |
| `onConfigError` | `(error) => void` | told why `config`, or a property that was removed, was refused (`error.code`, `error.field`) |
| `children` | React nodes | |

## Prefetch window options

The options of `usePrefetch(urls, opts)` and `setActiveWindow(urls, index, opts)`:

| Option | Type | Meaning |
|---|---|---|
| `ahead` | `number` | how many items past `currentIndex` to warm (default 2) |
| `behind` | `number` | how many items before it to keep warm (default 1) |
| `segmentCount` | `number` | for an HLS item, how many leading segments to fetch |

The core keeps `prefetch.window` videos of that window (3 by default), the nearest first. With the defaults a
window of 2 ahead and 1 behind holds 4 videos, so raise `prefetch.window` to keep them all.
