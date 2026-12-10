---
schema_version: 1
feature: rust-playback
entry_point: src/index.tsx
---

# Plan — Rust playback

An app can turn on `rustPlayback` on `CacheManagerProvider`. HLS is then downloaded, saved and served by
a Rust core under `rust/`, reached through the existing TurboModule; the cache index and eviction stay in
JavaScript. With the option off, or with a `urlKeyExtractor`, today's JavaScript proxy serves.

## Requirements

| req | clause | source |
|---|---|---|
| REQ-1 | The app grows by at most 3 MB per processor type with the download stack included | R0 (stop rule) |
| REQ-2 | Inside an app on both platforms the core refuses a bad origin certificate and accepts a valid one | R11 (stop rule) |
| REQ-3 | The core names a cache file exactly as JavaScript does, including the configured denylist | R6, RH1 |
| REQ-4 | Master and media playlists are rewritten when served, with today's proxy address form and a content type the player accepts | R1 |
| REQ-5 | For a segment not yet cached the player receives bytes before the download has finished | R2 |
| REQ-6 | Only a complete file from a successful answer is kept, inside the cache folder; an origin error reaches the player with its status | R3 |
| REQ-7 | Two requests for one segment at the same time cause one origin download | R4 |
| REQ-8 | The server listens on loopback only, forwards no connection-specific header and answers methods other than GET and HEAD with 405 | R12 |
| REQ-9 | The core serves only when `rustPlayback` is on and no `urlKeyExtractor` is set; otherwise the library behaves as 0.5.3 | R10 |
| REQ-10 | Videos cached by the JavaScript proxy play from the core without a new download, and the reverse | R6 |
| REQ-11 | With the origin unreachable a video already played or prefetched plays as far as its files are cached | R7 |
| REQ-12 | A byte-range request gets 206 with `Content-Range`, and a partial answer is never kept as a whole file | R5 |
| REQ-13 | fMP4 (`EXT-X-MAP`) and `EXT-X-BYTERANGE` playlists play through the core | R1 |
| REQ-14 | List prefetch also downloads the `EXT-X-MAP` file and downloads a shared file once, with the option on or off | Decided at shaping |
| REQ-15 | Eviction, remove and clear stay correct while the core writes: reported files are registered, a running download is not evicted, a removed video does not come back | R8 |
| REQ-16 | Cache status, server state and pre-cached MP4 playback behave as today | R8 |
| REQ-17 | The server starts on a random port with three tries, playback resumes after background and foreground, and no request is left without an answer | R9 |
| REQ-18 | A fault in the core or a bad value from JavaScript ends in an error, not a crash, and logs carry no full origin address | R13 |
| REQ-19 | Release builds of both host apps play and seek through the core on the iOS simulator and the Android emulator, and no video byte passes through JavaScript | R1, A6 |
| REQ-20 | The finished core still adds at most 3 MB per processor type, and a written report records the runs | R0, A6 |

## Cases

| case | req | kind | given | expect | check |
|---|---|---|---|---|---|
| REQ-1.1 | REQ-1 | happy | Release Android app with the core, four processor types | each grows by at most 3 MB over the app without it | `bash scripts/rust/stop-check.sh size-android` |
| REQ-1.2 | REQ-1 | boundary | Release iOS arm64 app with the core | grows by at most 3 MB | `bash scripts/rust/stop-check.sh size-ios` |
| REQ-1.3 | REQ-1 | invalid | | | n/a: no input; a measurement of a build |
| REQ-1.4 | REQ-1 | state | the built core is absent | the library and both apps still build, without the core | `bash scripts/rust/stop-check.sh without-core` |
| REQ-1.5 | REQ-1 | failure | the measured binary holds no core code or the baseline is missing | the measurement fails and names the reason, never reports within | `bash scripts/rust/stop-check.sh measure-self-test` |
| REQ-2.1 | REQ-2 | happy | iOS app, public HTTPS stream and a self-signed origin | first accepted, second refused | `bash scripts/rust/stop-check.sh cert-ios` |
| REQ-2.2 | REQ-2 | boundary | Android app, same two addresses | first accepted, second refused | `bash scripts/rust/stop-check.sh cert-android` |
| REQ-2.3 | REQ-2 | invalid | an address that is not http or https, or has no host | an error answer, no connection | `cargo test --manifest-path rust/Cargo.toml --test origin_tls` |
| REQ-2.4 | REQ-2 | state | Android verifier not initialised | an error answer, no crash | `cargo test --manifest-path rust/Cargo.toml --test origin_tls` |
| REQ-2.5 | REQ-2 | failure | Expo app prebuilt from the config plugin | the verifier's Android repository is declared and the app builds | `yarn jest plugin/__tests__/plugin.test.ts` |
| REQ-3.1 | REQ-3 | happy | the shared fixture of addresses | Rust and JavaScript give the same names | `cargo test --manifest-path rust/Cargo.toml --test cache_name` |
| REQ-3.2 | REQ-3 | boundary | non-ASCII, surrogate pairs, percent escapes, parameters whose locale order differs from byte order | same names | `yarn jest src/__tests__/cache-name-fixtures.test.ts` |
| REQ-3.3 | REQ-3 | invalid | an address with a raw `%` or no parseable form | no key, answered 400 as today | `cargo test --manifest-path rust/Cargo.toml --test cache_name` |
| REQ-3.4 | REQ-3 | state | a configured `denylistParams` list | the core uses it | `cargo test --manifest-path rust/Cargo.toml --test cache_name` |
| REQ-3.5 | REQ-3 | failure | an extension with unsafe characters | the name stays inside the cache folder | `cargo test --manifest-path rust/Cargo.toml --test cache_name` |
| REQ-4.1 | REQ-4 | happy | a master and a media playlist | every address points at the core; content type is a playlist type | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-4.2 | REQ-4 | boundary | a line with several quoted attributes, relative, absolute and root-relative addresses, CRLF | only the address attribute changes | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-4.3 | REQ-4 | invalid | a body that is not a playlist or not UTF-8 | an error or the body unchanged, no panic | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-4.4 | REQ-4 | state | the server restarts on another port | the stored origin text is rewritten with the new port | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-4.5 | REQ-4 | failure | the playlist cannot be written to disk | the player still gets the playlist | `cargo test --manifest-path rust/Cargo.toml --test playlist` |
| REQ-5.1 | REQ-5 | happy | a slow origin segment | first bytes arrive before the origin has finished | `cargo test --manifest-path rust/Cargo.toml --test segment_stream` |
| REQ-5.2 | REQ-5 | boundary | an empty and a very large segment | served whole with the right length | `cargo test --manifest-path rust/Cargo.toml --test segment_stream` |
| REQ-5.3 | REQ-5 | invalid | an origin answer with no `Content-Length` | streamed to the player; kept only if it ends cleanly | `cargo test --manifest-path rust/Cargo.toml --test segment_stream` |
| REQ-5.4 | REQ-5 | state | the player disconnects mid-way | the download finishes and the file is kept | `cargo test --manifest-path rust/Cargo.toml --test segment_stream` |
| REQ-5.5 | REQ-5 | failure | the origin drops mid-body | the player sees a short transfer and nothing is kept | `cargo test --manifest-path rust/Cargo.toml --test segment_stream` |
| REQ-6.1 | REQ-6 | happy | a 200 answer of the announced length | kept under its cache name | `cargo test --manifest-path rust/Cargo.toml --test keep_rules` |
| REQ-6.2 | REQ-6 | boundary | a body one byte short of the announced length, and a segment answer with one byte sent after the announced length | the short body is not kept; the byte after the length is not part of the answer, so the player gets, and the file keeps, exactly the announced bytes | `cargo test --manifest-path rust/Cargo.toml --test keep_rules` |
| REQ-6.3 | REQ-6 | invalid | 404 and 500 answers | the player gets that status; nothing kept | `cargo test --manifest-path rust/Cargo.toml --test keep_rules` |
| REQ-6.4 | REQ-6 | state | leftover `.core.part` files at start | removed; JavaScript `.part` files untouched | `cargo test --manifest-path rust/Cargo.toml --test keep_rules` |
| REQ-6.5 | REQ-6 | failure | the cache folder cannot be written | the player still receives the bytes | `cargo test --manifest-path rust/Cargo.toml --test keep_rules` |
| REQ-7.1 | REQ-7 | happy | two requests for one uncached segment | one origin request, both get all bytes | `cargo test --manifest-path rust/Cargo.toml --test single_flight` |
| REQ-7.2 | REQ-7 | boundary | the second request arrives when the download is nearly done | one origin request, full body | `cargo test --manifest-path rust/Cargo.toml --test single_flight` |
| REQ-7.3 | REQ-7 | invalid | | | n/a: no input beyond REQ-6 addresses |
| REQ-7.4 | REQ-7 | state | the first requester disconnects | the second still gets all bytes | `cargo test --manifest-path rust/Cargo.toml --test single_flight` |
| REQ-7.5 | REQ-7 | failure | the shared download fails | both get an error, and a later request tries again | `cargo test --manifest-path rust/Cargo.toml --test single_flight` |
| REQ-8.1 | REQ-8 | happy | GET and HEAD | answered; origin sees no connection-specific or `Host` header from the player | `cargo test --manifest-path rust/Cargo.toml --test server_rules` |
| REQ-8.2 | REQ-8 | boundary | the listening address | `127.0.0.1` only | `cargo test --manifest-path rust/Cargo.toml --test server_rules` |
| REQ-8.3 | REQ-8 | invalid | POST, missing origin parameter, non-http origin | 405, 400, 400 | `cargo test --manifest-path rust/Cargo.toml --test server_rules` |
| REQ-8.4 | REQ-8 | state | an origin parameter with its own percent escapes | decoded once | `cargo test --manifest-path rust/Cargo.toml --test server_rules` |
| REQ-8.5 | REQ-8 | failure | an oversized or cut-off request head | closed or 400, server keeps serving | `cargo test --manifest-path rust/Cargo.toml --test server_rules` |
| REQ-9.1 | REQ-9 | happy | `rustPlayback` on, no extractor | the core starts, the address form is unchanged | `yarn jest src/__tests__/rust-switch.test.ts` |
| REQ-9.2 | REQ-9 | boundary | the option unset or false | the JavaScript proxy serves | `yarn jest src/__tests__/rust-switch.test.ts` |
| REQ-9.3 | REQ-9 | invalid | on with a `urlKeyExtractor` | the JavaScript proxy serves | `yarn jest src/__tests__/rust-switch.test.ts` |
| REQ-9.4 | REQ-9 | state | the switch toggled and the provider remounted | one server running, readiness follows it | `yarn jest src/__tests__/rust-switch.test.ts` |
| REQ-9.5 | REQ-9 | failure | on, but the app was built without the core | server state `failed`, the player gets the origin address | `yarn jest src/__tests__/rust-switch.test.ts` |
| REQ-10.1 | REQ-10 | happy | files written by the JavaScript proxy | the core serves them with no origin request | `cargo test --manifest-path rust/Cargo.toml --test shared_cache` |
| REQ-10.2 | REQ-10 | boundary | a ranged file name with and without an extension | found | `cargo test --manifest-path rust/Cargo.toml --test shared_cache` |
| REQ-10.3 | REQ-10 | invalid | a JavaScript `.part` file | never served | `cargo test --manifest-path rust/Cargo.toml --test shared_cache` |
| REQ-10.4 | REQ-10 | state | files written by the core, option then off | the JavaScript proxy finds and registers them | `yarn jest src/__tests__/rust-shared-cache.test.ts` |
| REQ-10.5 | REQ-10 | failure | a registered file deleted from disk | downloaded again | `cargo test --manifest-path rust/Cargo.toml --test shared_cache` |
| REQ-11.1 | REQ-11 | happy | a played video, origin stopped | playlist from the stored copy, segments from disk | `cargo test --manifest-path rust/Cargo.toml --test offline` |
| REQ-11.2 | REQ-11 | boundary | only the first segments cached | those serve; the next gets an error status | `cargo test --manifest-path rust/Cargo.toml --test offline` |
| REQ-11.3 | REQ-11 | invalid | origin stopped and nothing stored | 502 | `cargo test --manifest-path rust/Cargo.toml --test offline` |
| REQ-11.4 | REQ-11 | state | origin answers 500 while a copy is stored | the stored copy serves and the old file is unchanged | `cargo test --manifest-path rust/Cargo.toml --test offline` |
| REQ-11.5 | REQ-11 | failure | the stored copy is unreadable | an error status, no hang | `cargo test --manifest-path rust/Cargo.toml --test offline` |
| REQ-12.1 | REQ-12 | happy | `bytes=a-b` on a miss | 206 with `Content-Range`, kept under the ranged name | `cargo test --manifest-path rust/Cargo.toml --test ranges` |
| REQ-12.2 | REQ-12 | boundary | `bytes=0-0`, the last byte, and a range cut from a whole file | correct bytes and header | `cargo test --manifest-path rust/Cargo.toml --test ranges` |
| REQ-12.3 | REQ-12 | invalid | `bytes=a-`, several ranges, garbage | served without being stored as a partial whole file | `cargo test --manifest-path rust/Cargo.toml --test ranges` |
| REQ-12.4 | REQ-12 | state | a ranged hit with a saved total, and one without | 206 with the total; 200 as today without | `cargo test --manifest-path rust/Cargo.toml --test ranges` |
| REQ-12.5 | REQ-12 | failure | the origin ignores `Range` and sends 200 | passed through; nothing stored under the ranged name | `cargo test --manifest-path rust/Cargo.toml --test ranges` |
| REQ-13.1 | REQ-13 | happy | the fMP4 and byte-range fixtures | rewritten and served with types the player accepts | `cargo test --manifest-path rust/Cargo.toml --test fmp4_byterange` |
| REQ-13.2 | REQ-13 | boundary | many ranges of one address | each under its own name | `cargo test --manifest-path rust/Cargo.toml --test fmp4_byterange` |
| REQ-13.3 | REQ-13 | invalid | an `EXT-X-MAP` with a `BYTERANGE` attribute | the address is rewritten, the attribute kept | `cargo test --manifest-path rust/Cargo.toml --test fmp4_byterange` |
| REQ-13.4 | REQ-13 | state | the fMP4 fixture cached, origin stopped | plays from disk, initialisation file included | `cargo test --manifest-path rust/Cargo.toml --test fmp4_byterange` |
| REQ-13.5 | REQ-13 | failure | the initialisation file answers 404 | that status reaches the player | `cargo test --manifest-path rust/Cargo.toml --test fmp4_byterange` |
| REQ-14.1 | REQ-14 | happy | prefetch of an fMP4 playlist | the initialisation file is downloaded | `yarn jest src/__tests__/prefetch-map-byterange.test.ts` |
| REQ-14.2 | REQ-14 | boundary | many byte-range lines over one file | one download | `yarn jest src/__tests__/prefetch-map-byterange.test.ts` |
| REQ-14.3 | REQ-14 | invalid | a malformed `EXT-X-MAP` line | skipped, the rest prefetched | `yarn jest src/__tests__/prefetch-map-byterange.test.ts` |
| REQ-14.4 | REQ-14 | state | option on and off | the same files written | `yarn jest src/__tests__/prefetch-map-byterange.test.ts` |
| REQ-14.5 | REQ-14 | failure | the initialisation file fails | nothing partial registered | `yarn jest src/__tests__/prefetch-map-byterange.test.ts` |
| REQ-15.1 | REQ-15 | happy | write reports from the core | playlist and segments registered with totals | `yarn jest src/__tests__/rust-bookkeeping.test.ts` |
| REQ-15.2 | REQ-15 | boundary | a report for a video evicted a moment before | it does not come back | `yarn jest src/__tests__/rust-bookkeeping.test.ts` |
| REQ-15.3 | REQ-15 | invalid | a report with missing or wrong fields | ignored, no throw | `yarn jest src/__tests__/rust-bookkeeping.test.ts` |
| REQ-15.4 | REQ-15 | state | remove during a download | cancel is awaited, then named and registered files deleted; a later playlist request allows writes again | `cargo test --manifest-path rust/Cargo.toml --test cancel` |
| REQ-15.5 | REQ-15 | failure | the cancel call rejects | registered files are still deleted | `yarn jest src/__tests__/rust-bookkeeping.test.ts` |
| REQ-16.1 | REQ-16 | happy | a playlist served fresh and from the stored copy | cache status `MISS` and `STALE-FALLBACK` events | `yarn jest src/__tests__/rust-status.test.ts` |
| REQ-16.2 | REQ-16 | boundary | no `cachePolicy` | the core serves; nothing is deleted for being unregistered | `yarn jest src/__tests__/rust-status.test.ts` |
| REQ-16.3 | REQ-16 | invalid | | | n/a: no new consumer input |
| REQ-16.4 | REQ-16 | state | a pre-cached MP4 | plays from the cached file as today | `yarn jest src/__tests__/rust-status.test.ts` |
| REQ-16.5 | REQ-16 | failure | the core stops unasked | server state leaves `ready` | `yarn jest src/__tests__/rust-status.test.ts` |
| REQ-17.1 | REQ-17 | happy | start | a random port is bound and reported | `yarn jest src/__tests__/rust-lifecycle.test.ts` |
| REQ-17.2 | REQ-17 | boundary | the first two ports are taken | the third try works; three failures give `failed` | `yarn jest src/__tests__/rust-lifecycle.test.ts` |
| REQ-17.3 | REQ-17 | invalid | a port out of range from JavaScript | rejected, no crash | `cargo test --manifest-path rust/Cargo.toml --test lifecycle` |
| REQ-17.4 | REQ-17 | state | stop then start, with requests in flight | every request gets an answer; playback resumes | `cargo test --manifest-path rust/Cargo.toml --test lifecycle` |
| REQ-17.5 | REQ-17 | failure | the origin never answers | the request ends with an error status | `cargo test --manifest-path rust/Cargo.toml --test lifecycle` |
| REQ-18.1 | REQ-18 | happy | normal use | log lines carry host and file name at most, no query | `cargo test --manifest-path rust/Cargo.toml --test faults` |
| REQ-18.2 | REQ-18 | boundary | a panic inside a request task | that request gets an error; the server keeps serving | `cargo test --manifest-path rust/Cargo.toml --test faults` |
| REQ-18.3 | REQ-18 | invalid | null and wrong-type arguments to the Android module from JavaScript; null, empty and non-UTF-8 values at the C entry points | the C entry points return an error code; a call from JavaScript with a promise rejects or throws, one without does nothing; the app stays alive and the core still serves | `bash scripts/acceptance/rust-bad-values.sh android` |
| REQ-18.4 | REQ-18 | state | the Release profile | built to unwind, so faults can be caught | `cargo test --manifest-path rust/Cargo.toml --test faults` |
| REQ-18.5 | REQ-18 | failure | null and wrong-type arguments to the iOS module from JavaScript | a call with a promise rejects or throws, one without does nothing; the app stays alive and the core still serves | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-19.1 | REQ-19 | happy | both apps, Release, iOS simulator | play and seek through the core; the origin log shows the core's requests | `bash scripts/acceptance/rust-cells.sh cli-ios` |
| REQ-19.2 | REQ-19 | boundary | the Expo app, Release, iOS simulator | same | `bash scripts/acceptance/rust-cells.sh expo-ios` |
| REQ-19.3 | REQ-19 | invalid | the CLI app, Release, Android emulator | same | `bash scripts/acceptance/rust-cells.sh cli-android` |
| REQ-19.4 | REQ-19 | state | the Expo app, Release, Android emulator | same | `bash scripts/acceptance/rust-cells.sh expo-android` |
| REQ-19.5 | REQ-19 | failure | the proxy is not reached or the JavaScript proxy served | the cell fails | `bash scripts/acceptance/rust-cells.sh self-test` |
| REQ-20.1 | REQ-20 | happy | the finished core, Android | within 3 MB per processor type | `bash scripts/rust/final-check.sh size-android` |
| REQ-20.2 | REQ-20 | boundary | the finished core, iOS arm64 | within 3 MB | `bash scripts/rust/final-check.sh size-ios` |
| REQ-20.3 | REQ-20 | invalid | | | n/a: no input |
| REQ-20.4 | REQ-20 | state | the report | has one row for each of the four cells, with a reason where not accepted, and no performance figure | `bash scripts/rust/final-check.sh report` |
| REQ-20.5 | REQ-20 | failure | | | n/a: covered by REQ-1.5 and REQ-19.5 |

## Flows

| place | affordance | calls | slice |
|---|---|---|---|
| Demo screen | U1 video player | the core server on loopback, or the JavaScript proxy | S2 |
| Demo screen | U2 readiness indicator | `subscribeServerState` | S2 |
| Demo screen | U3 "Rust playback" switch | provider option `rustPlayback`, remounts the provider | S2 |
| Demo screen | U4 source picker | `reverseProxyURL` for the chosen source | S1 |
| Demo screen | U5 cache status line | `RNCV_CACHE_STATUS` event | S5 |
| Demo screen | U6 prefetch, remove, clear buttons | `preCacheFor`, `removeCachedVideo`, `clearCache` | S5 |
| Maintainer terminal | U7 size added per processor type | `scripts/rust/measure.sh` | S1 |
| Maintainer terminal | U8 test origin log and modes | `scripts/origin/server.mjs` | S1 |
| Maintainer terminal | U9 name fixtures and Release run results | shared fixture, `scripts/acceptance/rust-cells.sh` | S7 |
| Repository documents | U10 report | `docs/baseline/rust-playback-report.md` | S7 |

## Slices

| slice | reqs | files | depends_on | entry_call_site |
|---|---|---|---|---|
| S1 | [REQ-1, REQ-2] | [rust/Cargo.toml, rust/Cargo.lock, rust/rust-toolchain.toml, rust/include/rncv_core.h, rust/src/lib.rs, rust/src/origin.rs, rust/src/server.rs, rust/src/android.rs, rust/src/ios.rs, rust/tests/origin_tls.rs, scripts/rust/env.sh, scripts/rust/build.sh, scripts/rust/measure.sh, scripts/rust/stop-check.sh, scripts/origin/server.mjs, scripts/origin/fixtures.sh, android/build.gradle, android/consumer-rules.pro, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, ios/CacheVideoHttpProxy.h, ios/CacheVideoHttpProxy.mm, react-native-cache-video.podspec, src/NativeCacheVideoHttpProxy.ts, src/__mock__/native-cache-video-http-proxy.js, src/__tests__/native-cache-video-http-proxy-mock.test.ts, plugin/src/index.ts, plugin/__tests__/plugin.test.ts, example/android/build.gradle, example/src/App.tsx, example/src/components/SourcePicker.tsx, example-expo/src/App.tsx, example-expo/src/components/SourcePicker.tsx, .gitignore, .eslintignore, src/__tests__/rust-lifecycle.test.ts] | | src/NativeCacheVideoHttpProxy.ts |
| S2 | [REQ-3, REQ-4, REQ-5, REQ-6, REQ-7, REQ-8, REQ-9] | [rust/Cargo.toml, rust/Cargo.lock, rust/src/lib.rs, rust/src/server.rs, rust/src/origin.rs, rust/src/cache_name.rs, rust/src/playlist.rs, rust/src/download.rs, rust/src/android.rs, rust/src/ios.rs, rust/include/rncv_core.h, rust/tests/common/mod.rs, rust/tests/cache_name.rs, rust/tests/playlist.rs, rust/tests/segment_stream.rs, rust/tests/keep_rules.rs, rust/tests/single_flight.rs, rust/tests/server_rules.rs, test-fixtures/cache-names.json, src/__tests__/cache-name-fixtures.test.ts, src/__tests__/rust-switch.test.ts, src/ProxyCacheManager.ts, src/Hooks/useProxyCacheProvider.tsx, src/Libs/rustCore.ts, src/NativeCacheVideoHttpProxy.ts, src/__mock__/native-cache-video-http-proxy.js, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, ios/CacheVideoHttpProxy.mm, example/src/App.tsx, example-expo/src/App.tsx] | S1 | src/index.tsx |
| S3 | [REQ-10, REQ-11] | [rust/src/server.rs, rust/src/playlist.rs, rust/src/download.rs, rust/src/cache_name.rs, rust/src/lib.rs, rust/tests/common/mod.rs, rust/tests/shared_cache.rs, rust/tests/offline.rs, src/__tests__/rust-shared-cache.test.ts, src/ProxyCacheManager.ts] | S1, S2 | src/index.tsx |
| S4 | [REQ-12, REQ-13, REQ-14] | [rust/src/server.rs, rust/src/playlist.rs, rust/src/download.rs, rust/src/cache_name.rs, rust/src/lib.rs, rust/tests/common/mod.rs, rust/tests/ranges.rs, rust/tests/fmp4_byterange.rs, rust/tests/keep_rules.rs, src/Provider/PrefetchWindow.ts, src/__tests__/prefetch-map-byterange.test.ts, src/__tests__/prefetch-window.test.ts, src/ProxyCacheManager.ts] | S1, S2, S3 | src/index.tsx |
| S5 | [REQ-15, REQ-16] | [rust/src/lib.rs, rust/src/server.rs, rust/src/playlist.rs, rust/src/download.rs, rust/src/registry.rs, rust/src/android.rs, rust/src/ios.rs, rust/include/rncv_core.h, rust/tests/common/mod.rs, rust/tests/cancel.rs, src/ProxyCacheManager.ts, src/Libs/rustCore.ts, src/Provider/PrefetchWindow.ts, src/NativeCacheVideoHttpProxy.ts, src/__mock__/native-cache-video-http-proxy.js, src/__tests__/rust-bookkeeping.test.ts, src/__tests__/rust-status.test.ts, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, ios/CacheVideoHttpProxy.mm, example/src/App.tsx, example/src/components/CacheControls.tsx, example-expo/src/App.tsx, example-expo/src/components/CacheControls.tsx] | S1, S2, S4 | src/index.tsx |
| S6 | [REQ-17, REQ-18] | [rust/Cargo.toml, rust/Cargo.lock, rust/src/lib.rs, rust/src/server.rs, rust/src/origin.rs, rust/src/download.rs, rust/src/android.rs, rust/src/ios.rs, rust/src/log.rs, rust/tests/common/mod.rs, rust/tests/lifecycle.rs, rust/tests/faults.rs, src/ProxyCacheManager.ts, src/Libs/rustCore.ts, src/__tests__/rust-lifecycle.test.ts, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, ios/CacheVideoHttpProxy.mm, scripts/acceptance/rust-bad-values.sh, example/src/components/BadValues.ts, example/src/App.tsx] | S1, S2, S4, S5 | src/index.tsx |
| S7 | [REQ-19, REQ-20] | [scripts/acceptance/rust-cells.sh, scripts/rust/final-check.sh, scripts/rust/measure.sh, scripts/origin/server.mjs, docs/baseline/rust-playback-report.md, rust/README.md, example/src/App.tsx, example-expo/src/App.tsx] | S1, S2, S5, S6 | n/a: proof scripts and report, not reached from the library entry |

## Risks

| risk | answer | cut |
|---|---|---|
| R0 or R11 fails in S1 (stop rules) | S1 is built first; a red size or certificate case ends the build and returns the pitch to the betting table; no later slice is built | |
| RH1 cache names differ between Rust and JavaScript | one shared fixture file run by Jest and `cargo test` | |
| RH2 a partial answer kept as a whole file | only `bytes=a-b` gets its own name; every other range is never stored as the whole file | |
| RH3 a segment does not name its playlist | it belongs to the last playlist served, as today; address form unchanged | |
| RH4 index in JavaScript while the core writes | core reports writes; JavaScript awaits cancel before deleting; no shared lock | |
| RH5 totals for ranged hits | saved in the JavaScript registry, handed to the core at start; unknown total answers 200 | |
| RH6 `BridgeServer` is public API | current native servers stay; the core is a second server | |
| RH7 the core's client skips app interceptors, proxy, pinning, cookies | stated in `rust/README.md` for the option | |
| RH8 spike code | read as reference only; certificate check never delays playback, connections have a limit, `cargo fmt --check` passes | |
| RH9 verifier Android repository only in `example/` | the library or the config plugin declares it so `example-expo/` builds | |
| RH10 playlist rewrite takes too much of a line | rewrite the address attribute only | |
| RH11 simulator timings read as phone numbers | none recorded | |
| RH12 byte-range and fMP4 content types; 0.5.3 behaviour unchecked | the core sets types from the address and playlist tags; JavaScript proxy is not changed apart from prefetch | |
| RH13 a Rust fault ends the app | Release profile unwinds; faults caught at the native boundary and in server tasks | |
| `cargo-ndk` is not installed | build with `cargo rustc` and NDK linkers, as the spike did | |
| The scorer stops a command after 10 minutes | device scripts build incrementally and handle one platform per command; a worker warms the build before the score | |
| The pitch names a separate Android machine | Android cells run on the emulator of this Mac; a cell that cannot run is reported not accepted | |
| Valid-certificate check needs the public HTTPS stream | a network failure is reported as not run, never as accepted | |
| No-goes: secret per start, private or loopback origin blocking, limits, binaries, publishing, security test, baseline | | pitch 3 |
| No-goes: index and eviction in Rust | | pitch 4 |
| No-goes: MP4 through the proxy, prefetch in the core, network recovery, native client | | pitch 5 |
| No-goes: live or encrypted HLS, background audio, disconnect setting, changing the JavaScript proxy | | out of scope |
