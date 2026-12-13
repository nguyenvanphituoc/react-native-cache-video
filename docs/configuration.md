# Configuration

Every option of `CoreConfig`, the typed calls on the cache manager, and the key rules that decide a cache key.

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
| `origin.headers` | headers the core sends to an origin, by host: `[{ host: 'cdn.example.com' \| '*.example.com', headers: { Name: 'value' } }]`, applied in order; nothing is sent to a host no rule names; a header the core sets itself (`Range`, `Host`, ...) is refused; a later `configure` replaces the list | none |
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


## Key rules

Cache identity is derived automatically: the URL's **host + path + non-signing query params**,
with signing parameters stripped before hashing. A re-signed CloudFront URL therefore hits the
same cache entry instead of re-downloading.

Stripped by default: `Expires`, `Signature`, `Key-Pair-Id`, `Policy`, `token`, and any
`X-Amz-*` parameter (prefix match, case-insensitive). Every other query parameter is part of
the identity, so two URLs differing in a real parameter stay distinct entries.

To change it with the Rust core, give **`keyRules`**. They are plain JSON, applied in order, so the core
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

## Provider props

`CacheManagerProvider` accepts:

| Prop | Type | Default | Meaning |
|---|---|---|---|
| `cachePolicy` | `MemoryCachePolicyInterface` | `FreePolicy` | eviction strategy. With the Rust core (the default) and no `config`, `LFUPolicy(n)` becomes `cache.maxVideos: n`, `LFUSizePolicy(mb)` becomes `cache.maxBytes`, and `FreePolicy` is no limit (one log line says so); any other policy class is refused with `OPTION_REMOVED` and nothing starts. Not used when `config` is given: set `config.cache` |
| `devMode` | `boolean` | `true` | verbose logging |

With the Rust core, `cachePolicy` is read only when the provider has no `config` and no `rustPlayback`; otherwise set `config.cache`.

The constructor takes **megabytes** and converts internally to bytes.

## Prefetch window options

**Window options** (`SetActiveWindowOpts`):

| Option | Type | Meaning |
|---|---|---|
| `ahead` | `number` | how many items past `currentIndex` to warm |
| `behind` | `number` | how many items before it to keep warm |
| `segmentCount` | `number` | for an HLS item, how many leading segments to fetch after the playlist |
