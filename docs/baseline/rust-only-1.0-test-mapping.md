# Rust-only 1.0: removed tests and what replaces them

The JavaScript proxy and its storage, policy and prefetch code were removed with their tests. Each
removed test names the test that checks the same behaviour now, or says why none is needed
(`none: …`). A replacement checks the behaviour where it lives now, in the Rust core
(`rust/tests/`) or at the JavaScript surface (`src/__tests__/`); it is not a line by line port.

`node scripts/lint/removed-code.mjs tests` fails when a removed test file has no row here, when a row
names a test that does not exist, or when a row has neither a test nor a reason.

## Removed test files

| Removed test file | Replaced by | What it checked |
|---|---|---|
| `android/src/test/java/com/cachevideo/httpServer/ServerTest.kt` | none: it tested the removed Android server; the core's server is tested by `rust/tests/server_rules.rs` and `rust/tests/lifecycle.rs` | the removed Android server |
| `src/__tests__/android-streamed-download-integration.test.ts` | `rust/tests/dl_disk.rs`, `rust/tests/dl_faults.rs` | streaming a download to disk |
| `src/__tests__/android-streamed-download.cancel.test.ts` | `rust/tests/cancel.rs` | cancelling a streamed download |
| `src/__tests__/android-streamed-download.stream.test.ts` | `rust/tests/dl_disk.rs`, `rust/tests/dl_memory.rs` | a large body without holding it in memory |
| `src/__tests__/bridge-dispatch-refusal.test.ts` | `rust/tests/server_rules.rs` | refused requests |
| `src/__tests__/cache-key-policy.default-policy.test.ts` | `rust/tests/key_rules.rs`, `rust/tests/cache_name.rs` | configured key rules and signing parameters |
| `src/__tests__/cache-key-policy.derivation.test.ts` | `rust/tests/cache_name.rs`, `rust/tests/key_lookup.rs` | deriving a cache key |
| `src/__tests__/cache-name-fixtures.test.ts` | `rust/tests/cache_name.rs` | the shared name fixtures |
| `src/__tests__/content-range.fallback-eviction.test.ts` | `rust/tests/ranges.rs` | totals of kept ranges |
| `src/__tests__/content-range.media-hls.test.ts` | `rust/tests/ranges.rs` | `Content-Range` of a cache hit |
| `src/__tests__/eviction-download-guard.test.ts` | `rust/tests/evict_protect.rs`, `rust/tests/index_policy.rs` | no eviction of a video in use |
| `src/__tests__/full-lifecycle.origin-listener.test.ts` | `rust/tests/offline.rs`, `rust/tests/playlist.rs` | proxy from first request to offline replay |
| `src/__tests__/full-lifecycle.prefetch-playback.test.ts` | `rust/tests/prefetch.rs`, `rust/tests/playlist.rs` | prefetch, then playback from the cache |
| `src/__tests__/full-lifecycle.prefetch-ranged.test.ts` | `rust/tests/pf_window.rs`, `rust/tests/ranges.rs` | prefetch of byte ranges |
| `src/__tests__/full-lifecycle.remove-offline.test.ts` | `rust/tests/key_remove.rs`, `rust/tests/offline.rs` | removal, then offline playback |
| `src/__tests__/full-lifecycle.rotation-evict.test.ts` | `rust/tests/key_lookup.rs`, `rust/tests/evict.rs` | re-signed addresses and eviction |
| `src/__tests__/hls-ingest-prefetch-forwarder.test.ts` | `src/__tests__/core-only-public-calls.test.ts`, `rust/tests/pf_window.rs` | `setActiveWindow` reaching the prefetch |
| `src/__tests__/hls-ingest.playlist.test.ts` | `rust/tests/playlist.rs` | rewriting and keeping playlists |
| `src/__tests__/hls-ingest.segment.test.ts` | `rust/tests/segment_stream.rs`, `rust/tests/playlist.rs` | serving and keeping segments |
| `src/__tests__/http-proxy.test.ts` | `rust/tests/server_rules.rs`, `rust/tests/limits.rs` | the server's request handling |
| `src/__tests__/issue-5-incomplete-file.test.ts` | `rust/tests/dl_faults.rs` | an incomplete file is never served |
| `src/__tests__/media-origin-status.test.ts` | `rust/tests/dl_faults.rs`, `rust/tests/faults.rs` | an origin error is not cached |
| `src/__tests__/memory-cache-policy-guard.test.ts` | `src/__tests__/one-config.removed.test.tsx` | a policy object is refused: policies are no longer objects |
| `src/__tests__/open-range.test.ts` | `rust/tests/ranges.rs` | open and several ranges |
| `src/__tests__/pin-cancel-guard.test.ts` | `rust/tests/evict_protect.rs` | marks on a video in use |
| `src/__tests__/pin-cancel-regression.test.ts` | `rust/tests/cancel.rs`, `rust/tests/evict_protect.rs` | cancel and eviction together |
| `src/__tests__/pin-cancel-remove.test.ts` | `rust/tests/cancel.rs`, `rust/tests/key_remove.rs` | removing a video that downloads |
| `src/__tests__/pin-cancel-verified-write.headers-status.test.ts` | `rust/tests/dl_faults.rs` | status and length checked before keeping a file |
| `src/__tests__/pin-cancel-verified-write.write-temp.test.ts` | `rust/tests/dl_disk.rs` | temporary file, then rename |
| `src/__tests__/playlist-origin-status.test.ts` | `rust/tests/playlist.rs`, `rust/tests/offline.rs` | playlist when the origin fails |
| `src/__tests__/prefetch-map-byterange.test.ts` | `rust/tests/fmp4_byterange.rs` | `EXT-X-MAP` and byte ranges |
| `src/__tests__/prefetch-window.bug3-integration.test.ts` | `rust/tests/pf_window.rs`, `rust/tests/pf_yield.rs` | prefetch beside playback |
| `src/__tests__/prefetch-window.bug3-register.test.ts` | `rust/tests/pf_window.rs` | what a prefetch keeps |
| `src/__tests__/prefetch-window.bug3-segments.test.ts` | `rust/tests/pf_window.rs` | segments of each video |
| `src/__tests__/prefetch-window.hls-asset.test.ts` | `rust/tests/pf_window.rs` | prefetch of a playlist |
| `src/__tests__/prefetch-window.set-window.test.ts` | `rust/tests/pf_window.rs`, `src/__tests__/core-only-public-calls.test.ts` | moving the window |
| `src/__tests__/prefetch-window.teardown-descent.test.ts` | `rust/tests/pf_window.rs` | leaving the window and stopping |
| `src/__tests__/proxy-refusals-integration.test.ts` | `rust/tests/server_rules.rs`, `rust/tests/secret.rs` | refusals of the proxy |
| `src/__tests__/read-eviction.test.ts` | `rust/tests/index_policy.rs` | reading never evicts what is read |
| `src/__tests__/registry-eviction.evict.test.ts` | `rust/tests/evict.rs`, `rust/tests/index_policy.rs` | what eviction deletes |
| `src/__tests__/registry-eviction.registry.test.ts` | `rust/tests/index_store.rs`, `rust/tests/upgrade_081.rs` | the saved record of the cache |
| `src/__tests__/review-fixes.test.ts` | `rust/tests/ranges.rs`, `src/__tests__/url.test.ts` | ranged names, origins containing `%` |
| `src/__tests__/rust-bookkeeping.test.ts` | `src/__tests__/rust-index.events-downloads.test.ts`, `rust/tests/cancel.rs` | what the poll brings, stopping writes |
| `src/__tests__/rust-index-modes.in-scope-registry.test.ts` | `src/__tests__/core-default.engine.test.ts` | the index owns the folder, or the start fails |
| `src/__tests__/rust-index-modes.option-startup.test.ts` | `src/__tests__/core-default.engine.test.ts`, `src/__tests__/core-config.configuration.test.ts` | what a start chooses from the options |
| `src/__tests__/rust-shared-cache.test.ts` | `rust/tests/shared_cache.rs`, `rust/tests/upgrade_081.rs` | files written by the JavaScript code are served |
| `src/__tests__/rust-switch.test.ts` | `src/__tests__/rust-lifecycle.test.ts`, `src/__tests__/core-default.engine.test.ts` | starting and stopping the core |
| `src/__tests__/safe-file-names.test.ts` | `rust/tests/cache_name.rs`, `rust/tests/security_probe_limits.rs` | names that stay inside the folder |
| `src/__tests__/serve-guard.test.ts` | `rust/tests/dl_faults.rs`, `rust/tests/key_lookup.rs` | only a whole file is served |
| `src/__tests__/signature-rotation.test.ts` | `rust/tests/key_rules.rs`, `rust/tests/key_lookup.rs` | a new signature hits the same file |
| `src/__tests__/verified-cache-writes.test.ts` | `rust/tests/dl_disk.rs`, `rust/tests/dl_faults.rs` | verified writes |

## Cases removed from test files that stay

| Test file | Replaced by | Removed cases |
|---|---|---|
| `src/__tests__/core-default.provider.test.ts` | `src/__tests__/one-config.removed.test.tsx` | 16.6 and 16.9 (`cachePolicy`, `legacyJsProxy`, `rustPlayback`) |
| `src/__tests__/core-config.origin-headers.test.ts` | `src/__tests__/one-config.removed.test.tsx` | headers refused with `legacyJsProxy` |
| `src/__tests__/core-mp4-route.test.ts` | none: there is no JavaScript proxy to refuse an MP4 | 26.5 |
| `src/__tests__/core-removed-options.test.ts` | none: `setDefaultCacheKeyPolicy` is gone, and `urlKeyExtractor` in the configuration is still refused | 18.2, the key function set the older way |
| `src/__tests__/server-start.test.ts` | `src/__tests__/rust-lifecycle.test.ts` | `HttpProxy` and `BridgeServer` port and name checks; a start that resolves no number |
| `src/__tests__/index.test.tsx` | none: they drove the test mock through the removed classes | blob-util `dataTask`, `HttpProxy` wiring |
| `src/Hooks/usePrefetch.test.ts` | none: the policies are removed, and `removed-code.mjs js` keeps them out | exports of the three policies |
| `src/__tests__/rust-secret.test.ts` | none: there is no JavaScript proxy | the secret is not given to the JavaScript proxy |
| `src/__tests__/rust-status.test.ts` | `rust/tests/index_store.rs`, `src/__tests__/core-only-use-video.test.tsx` | no cache policy; a pre-cached MP4 played from its file |
| `src/__tests__/rust-index.events-downloads.test.ts` | `rust/tests/evict.rs`, `rust/tests/index_policy.rs` | eviction report; registering what JavaScript downloaded |
| `src/__tests__/rust-index.calls.test.ts` | `rust/tests/key_remove.rs`, `src/__tests__/core-only-data-path.test.ts` | removal and reading of files JavaScript downloaded; a new limit from a policy object |
| `src/__tests__/rust-lifecycle.test.ts` | `rust/tests/cancel.rs` | a rejected cancel from JavaScript |
| `src/__tests__/react-native-url.test.ts` | `rust/tests/pf_window.rs` | the JavaScript pre-cache walking a playlist |
| `src/__tests__/issue-8-fallback-reasons.test.ts` | `src/__tests__/core-mp4-route.test.ts` | an MP4 address refused as unsupported |
