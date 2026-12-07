# Changelog

## 0.5.2

Patch release. No code change is needed in your app.

### Fixes

- **Local proxy is loopback only.** The Android and iOS proxy binds to `127.0.0.1` only and no longer advertises over Bonjour. The `serviceName` option is still accepted and ignored.
- **Unexpected requests are refused.** Android answers methods other than GET and HEAD with 405, serves one waiter per request, and answers waiting requests with 503 when the proxy stops (iOS stop also answers 503). The JS bridge server answers 405 when no handler matches.
- **A provider re-render no longer stops the proxy.** `CacheManagerProvider` built a new cache manager on every render, and in dev mode (the default) each one stopped the running server while the state still said `ready`, so playback stalled after the first re-render. The manager is now built once per mounted provider.
- **`cachePolicy` is optional again.** A `CacheManagerProvider` mounted without `cachePolicy` threw a TypeError, because `isMemoryCachePolicyInterface(undefined)` threw instead of answering `false`. The guard now returns a plain `true` or `false` for any value.
- **Cache file names are always safe.** A cached file name is never a raw address; unsafe output from a custom `urlKeyExtractor` is hashed, and a request whose key cannot be derived gets 400.

### Upgrade note

Videos cached under an unsafe custom `urlKeyExtractor` key download again once after upgrading, because their file name changes. Default keys are unaffected.
