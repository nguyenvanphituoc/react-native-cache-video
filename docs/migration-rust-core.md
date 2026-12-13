# Migrating to the Rust core as the default engine

The Rust core is the default engine of `configure`. An app that calls `cacheManager.configure(config)` or
passes `config` to `<CacheManagerProvider>` is served by the core; the JavaScript proxy is kept only behind
`legacyJsProxy: true`, which is deprecated and goes in a later version.

## Read this first: the provider default

**A provider with no `config` runs the Rust core.** Since round 2 of this change the default of
`<CacheManagerProvider>` is flipped: with no `config` and no `rustPlayback` prop it runs `configure({})`. An app
that must stay on the JavaScript proxy for now passes `config={{ legacyJsProxy: true }}`. An explicit
`rustPlayback` (true or false) keeps its older behaviour. To set the core up, pass `config`:

```tsx
<CacheManagerProvider config={{ cache: { maxVideos: 20 } }} onConfigError={(error) => console.warn(error.code)}>
```

A refused `config` starts nothing: no server, and no fallback to the JavaScript proxy. `onConfigError` is told
why (`CONFIG_INVALID`, `OPTION_REMOVED`, `CORE_MISSING`, `CORE_INIT_FAILED`, `ENGINE_CONFLICT`).

## Removed options and their replacements

Passing one of these to `configure` or `config` is refused with the error code `OPTION_REMOVED` (the field names
the option). `legacyJsProxy: true` accepts them as before.

| Removed option | Replacement |
|---|---|
| `delegate` (a `MemoryCacheDelegate`) | `cache.chooseVictims(candidates, request)` picks what to drop; the core's log events `eviction` and `policy_fallback` (`logging.onLog`) tell what was dropped |
| `urlKeyExtractor` | `keyRules`: `dropParams`, `keepParams`, `dropHost`, `keepHost`, `replacePathPart`. `cacheManager.explainKey(url)` shows the key and the rule that shaped it |
| `onAccess` | `cache.onAccessBatch(batch)`: counts of reads, delivered in batches |
| `onEvict` | the `eviction` event of `logging.onLog`, with `level: 'info'` |
| `FreePolicy`, `LFUPolicy`, `LFUSizePolicy` as `cachePolicy` | `cache.maxVideos` or `cache.maxBytes` (not both), and `chooseVictims` for your own order. On `<CacheManagerProvider>` with no `config`, the three are mapped for you: `LFUPolicy(n)` to `maxVideos: n`, `LFUSizePolicy(mb)` to `maxBytes`, `FreePolicy` to no limit (one log line says so) |
| a custom `cachePolicy` class | `cache.maxVideos` or `cache.maxBytes` with `chooseVictims`; the provider refuses the class with `OPTION_REMOVED` (field `cachePolicy`) and starts nothing |
| `HttpProxy`, `CacheVideoHttpProxy` (exports of the raw native module) | `CacheManagerProvider`, `useProxyCacheManager()` and `useAsyncCache()`; `BridgeServer` is still exported |

`cache.protect` is a list of keys, as `dump()` lists them, that the core never evicts: not offered to
`chooseVictims`, not deleted by its reply, not deleted by the built-in policy. A key that is not cached is
ignored; when every cached video is protected nothing is evicted and the log says `eviction_all_protected`; at most
10000 keys; a later `configure` replaces the list. A video just read or added, or in use, is also never offered to
the policy (the request lists them under `protected`).

## The configuration

```ts
const config: CoreConfig = {
  cache: { maxVideos: 2, chooseVictims, onAccessBatch, protect: [] },
  prefetch: { window: 3, concurrency: 1, runInBackground: true },
  keyRules: [{ rule: 'dropParams', params: ['token'] }],
  logging: { level: 'info', ringSize: 256, evictionTimeoutMs: 2000, onLog },
  clear: { onStart: false },
};
```

`prefetch.concurrency` counts videos; the files of one video are fetched up to four at a time.

`chooseVictims` gets the candidates (the one used longest ago first) and the whole request, and returns the keys
to drop, or a promise of them. It runs inside the poll that JavaScript makes every 500 ms. If JavaScript does
not answer within `logging.evictionTimeoutMs` (default 2000 ms) because it is busy, the core applies its
built-in policy and logs `policy_fallback`: the limit holds while JavaScript is busy.

## Typed calls

`cacheManager.prefetch(urls)`, `clear()`, `remove(key)`, `dump()`, `status()` and `explainKey(url)` reject with a
stable code (`NOT_CONFIGURED`, `INVALID_ARGUMENT`, `CORE_REFUSED`) and never crash the app on a wrong value.
`remove(key)` takes the key as `dump()` lists it, and `explainKey(url).key` is spelled the same way.
`reverseProxyURL(url)` gives a core address to an HLS playlist and, with the core, to an `.mp4` or `.m4v`
address (the fragment dropped, the query kept), so a player reaches the core's MP4 path; any other address stays
`UNSUPPORTED_URL`. `cacheManager.reportAppState('active' | 'background')` tells the core the state of the app (the
provider calls it at each change).

## What is not measured

- Nothing is measured on a real phone; every figure is of an iOS simulator or an Android emulator on one Mac,
  and `docs/baseline/rust-only-perf.md` says so.
- The oldest supported iOS and Android systems are not run: no virtual device of them is installed.
- The first seek on a large MP4 that is not cached waits for the whole download (the core buffers it up to the
  file limit). This was not measured on a device.
- The prefetch of a master playlist follows only its first variant, so a separate audio rendition is not cached
  by prefetch.
- Key rules do not apply to a name a playlist taught the core (a relative line with a query).
- `reportAppState` reaches the core, but the provider still stops the server when the app goes to the background,
  so `prefetch.runInBackground` has no effect there; the state is sent again when the server is back.
- The cells of `docs/baseline/rust-only-matrix.md` that could not be run are `not accepted` there, with the
  reason. No gain in speed or memory is claimed anywhere in this guide.
