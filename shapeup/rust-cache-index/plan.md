---
schema_version: 1
feature: rust-cache-index
entry_point: "src/index.tsx"
---

# Plan — rust-cache-index

With `rustPlayback` on, no `urlKeyExtractor` and one of the three built-in policies (`FreePolicy`, `LFUPolicy`,
`LFUSizePolicy`), the Rust core keeps the one record of what is cached, evicts by the chosen policy while
JavaScript is busy, carries the old JavaScript registry over once, and takes the files JavaScript downloads
(MP4, prefetch) into the same record. In every other mode the JavaScript registry stays exactly as it is, and
the core creates no index and evicts nothing. Nothing is merged, tagged or published.

## Requirements

| req | clause | source |
|---|---|---|
| REQ-1 | With `rustPlayback` on, no `urlKeyExtractor` and a built-in policy, one index written atomically by the core decides what is cached, and after a forced kill the next start matches the files on disk | R0, A1 |
| REQ-2 | In that mode the count limit of `LFUPolicy` and the size limit of `LFUSizePolicy` hold while JavaScript is busy or paused | R1, A3 |
| REQ-3 | The first start in that mode carries the old JavaScript registry over once, byte-range totals included, so no cached video downloads again | R2, A2 |
| REQ-4 | `FreePolicy`, `LFUPolicy` and `LFUSizePolicy` pick the same victims in the core as they do in JavaScript today | R3, A3 |
| REQ-5 | A video being played or downloaded is never evicted | R4, A3 |
| REQ-6 | `clearCache`, `removeCachedVideo`, `preCacheFor`, `preCacheForList` and `usePrefetch` behave as before, and a removed video does not come back, even with the old registry file still present | R5, A4 |
| REQ-7 | The cache status events (`HIT`, `MISS`, `STALE-FALLBACK`) are still emitted | R6, A4 |
| REQ-8 | MP4 and prefetch files that JavaScript downloads register through the index and are evicted with it | RH2, A4 |
| REQ-9 | A damaged index, or one of an unknown version, never deletes the cache without notice | RH6, A1 |
| REQ-10 | Exactly one owner decides eviction for a cache folder in each start: the core in the in-scope mode, the JavaScript registry in the default proxy, with a custom policy or delegate, and with a `urlKeyExtractor`; the old registry file is never changed by the core | gate decision |
| REQ-11 | The in-scope mode is observed on an iOS simulator and an Android emulator in both host apps: a forced kill, an upgrade and the limit while JavaScript is paused | R0, R1, R2 |
| REQ-12 | The README, the release notes and the Rust README say first which modes the index covers and which keep the JavaScript registry | gate decision |

## Cases

| case | req | kind | given | expect | check |
|---|---|---|---|---|---|
| REQ-1.1 | REQ-1 | happy | three videos cached, the core stopped cleanly and started again | the index lists exactly those three and no other file | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-1.2 | REQ-1 | boundary | an empty cache folder; a folder with one file and no index; an index that lists one file the disk no longer has | empty gives an empty index; the unlisted file is adopted or removed by one stated rule; the missing file is dropped from the index | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-1.3 | REQ-1 | invalid | the index file written as a temporary file and the process killed before the rename; and killed after it | the old index is read in the first case and the new one in the second; never a half-written file | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-1.4 | REQ-1 | state | a download in progress when the process is killed (a `.core.part` file) | at next start the part file is removed and the index does not list it | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-1.5 | REQ-1 | failure | the cache folder cannot be written (read-only) | the core reports it and serves from the origin; it does not crash | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-2.1 | REQ-2 | happy | `LFUPolicy` with capacity 2 and a third video cached while no JavaScript runs | the least used one is evicted and its files are gone from disk | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-2.2 | REQ-2 | boundary | `LFUSizePolicy` with a limit of 1 MiB; entries of 400 KiB, 400 KiB and 400 KiB, then exactly 1 MiB total, then 1 MiB + 1 byte | the total stays within the limit after each add; exactly the limit is kept | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-2.3 | REQ-2 | invalid | a capacity of 0, of -1, of 1.5 and a size limit of 0 passed to the core | rejected with a stable error code; the previous limit stays | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-2.4 | REQ-2 | state | a video added through the core while nothing polls it and no JavaScript call is made | eviction still runs inside the core and the report is queued for the next poll | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-2.5 | REQ-2 | failure | one entry that cannot be evicted (in use) and the total over the limit | the total stays over the limit until the entry is free, then it is evicted; no error | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-3.1 | REQ-3 | happy | a version-2 JavaScript registry with two videos, one with byte-range totals, and their files on disk | after the first start the index holds both with their totals; the next ranged request is answered 206 from disk with no origin request | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-3.2 | REQ-3 | boundary | a registry with zero entries; with one entry whose file is missing; with a segment total for a path that is not listed | an empty index; the missing one is dropped; the stray total is kept only if its file exists | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-3.3 | REQ-3 | invalid | a registry that is not JSON, one of version 1, one of version 3 | no migration, the old file untouched, a notice is returned, nothing deleted | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-3.4 | REQ-3 | state | migration done, the video removed, the process restarted with the old file still present | the marker stops a second read; the removed video stays removed | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-3.5 | REQ-3 | failure | the process killed during migration | the next start migrates again from the unchanged old file and ends in the same index | `cargo test --manifest-path rust/Cargo.toml --test index_migrate` |
| REQ-4.1 | REQ-4 | happy | the sequence of accesses and adds of the JavaScript `LFUPolicy` tests replayed | the same victims in the same order | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-4.2 | REQ-4 | boundary | frequency 0 (not yet counted) and a tie; the entry being read; `LFUSizePolicy` with two entries left; more than 10 candidates | the same choice as the JavaScript policy in each (oldest for frequency 0, the read entry skipped, stop at two entries, 10 candidates at most) | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-4.3 | REQ-4 | invalid | `FreePolicy` with any number of videos | nothing is ever evicted | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-4.4 | REQ-4 | state | access counts before and after a restart | the counts survive the restart and give the same victim | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-4.5 | REQ-4 | failure | the JavaScript tests of the three policies | still pass unchanged (the JavaScript policies are not removed) | `yarn jest src/__tests__/registry-eviction.test.ts src/__tests__/read-eviction.test.ts src/__tests__/eviction-download-guard.test.ts` |
| REQ-5.1 | REQ-5 | happy | a video playing and the limit exceeded by another add | the playing video and all its files stay | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-5.2 | REQ-5 | boundary | a video whose only open request ended one moment before an add; and a second player opened on it during eviction | free after the end; protected the moment the second opens | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-5.3 | REQ-5 | invalid | a download in progress (a `.core.part` file) and the limit exceeded | the downloading video is not evicted | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-5.4 | REQ-5 | state | a download registered as in use by the bridge call, and the limit exceeded | not evicted until it is released | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-5.5 | REQ-5 | failure | a player that never closes its request | the video stays protected only while the connection exists; when it drops the video is free | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-6.1 | REQ-6 | happy | `removeCachedVideo` on one cached video, then `clearCache` | the files are gone, the index is empty, the calls resolve as before | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-6.2 | REQ-6 | boundary | `removeCachedVideo` on a video that is not cached; `clearCache` on an empty cache; `preCacheForList` with an empty list | no error, no change, the same results as before | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-6.3 | REQ-6 | invalid | `removeCachedVideo('')`, `removeCachedVideo` with a number, `preCacheFor` with no argument | the same rejection as today | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-6.4 | REQ-6 | state | a video removed during its own download | it stays removed and nothing is written after the removal | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-6.5 | REQ-6 | failure | the core not running when `removeCachedVideo` is called | the call rejects with a stable code and the files are untouched | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-6.6 | REQ-6 | state | `usePrefetch` over a window of videos, then a re-render of the provider | the window is prefetched once; the re-render does not stop the server or reset the index | `yarn jest src/Hooks/usePrefetch.test.ts src/__tests__/provider-rerender.test.tsx` |
| REQ-7.1 | REQ-7 | happy | a video missed, then cached, then played again | a `MISS` event with the key, and none that was not emitted before (no proxy emits `HIT` today; the type names it) | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-7.2 | REQ-7 | boundary | a stale file served when the origin is down | `STALE-FALLBACK` | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-7.3 | REQ-7 | invalid | an event report with an unknown kind or a missing key | ignored without an error and without an event | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-7.4 | REQ-7 | state | a subscriber that joins late | it receives the events from then on, as before | `yarn jest src/__tests__/issue-6-late-subscriber.test.ts src/__tests__/rust-status.test.ts` |
| REQ-7.5 | REQ-7 | failure | n/a: an event is a report, a lost one is not an error; REQ-7.3 covers a bad one | | n/a: covered by REQ-7.3 |
| REQ-8.1 | REQ-8 | happy | an MP4 downloaded by JavaScript and a prefetched playlist with its segments | each is registered in the index with its size and is evicted with the others | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-8.2 | REQ-8 | boundary | a registration of a file of 0 bytes; of exactly the size limit | 0 bytes is refused; exactly the limit is kept | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-8.3 | REQ-8 | invalid | a registration of a path outside the cache folder, one with `..`, one for a file that does not exist | refused; nothing indexed | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-8.4 | REQ-8 | state | the same file registered twice | one entry | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-8.5 | REQ-8 | failure | a JavaScript download that fails verification | the part file is deleted and nothing is registered | `yarn jest src/__tests__/rust-index.test.ts` |
| REQ-9.1 | REQ-9 | happy | a valid index of the current version | read without a notice | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.2 | REQ-9 | boundary | an index with a trailing byte, an empty file, and one of 0 entries | an empty file and 0 entries are read as empty with a notice; the trailing byte is a damaged index | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.3 | REQ-9 | invalid | an index of an unknown version and one that is not JSON | the cache folder is not changed; a notice is returned; the damaged file is kept beside the new one under a new name | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.4 | REQ-9 | state | a damaged index and files on disk | the files are adopted again by their names so the cache is not lost | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.5 | REQ-9 | failure | the notice cannot be delivered because JavaScript is not running | it is kept and delivered at the next poll | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.6 | REQ-9 | state | 3 HLS videos (33 files) in the folder with the index missing, empty, truncated, and with a BOM, then a start with `LFUPolicy` of count 3 | no playlist and no segment is deleted by the count limit; adopted loose files are never evicted singly by count (a size limit may still evict them) | `cargo test --manifest-path rust/Cargo.toml --test index_store` |
| REQ-9.7 | REQ-9 | state | files that the default proxy wrote while the option was off, then the option on again with `LFUPolicy` of count 3 | the adopted files are kept; nothing the index listed before is evicted because of them | `cargo test --manifest-path rust/Cargo.toml --test index_policy` |
| REQ-10.1 | REQ-10 | happy | `rustPlayback` on, no extractor, `LFUPolicy` | the core index decides; the JavaScript registry does not load, evict or write | `yarn jest src/__tests__/rust-index-modes.test.ts` |
| REQ-10.2 | REQ-10 | boundary | the default proxy; `rustPlayback` on with a `urlKeyExtractor`; `rustPlayback` on with a custom `MemoryCachePolicyInterface`; with a custom `MemoryCacheDelegate` | in each the JavaScript registry decides, and the core creates no index and evicts nothing | `yarn jest src/__tests__/rust-index-modes.test.ts` |
| REQ-10.3 | REQ-10 | invalid | a policy object that fails `isMemoryCachePolicyInterface` | no registry and no index, as today | `yarn jest src/__tests__/rust-index-modes.test.ts src/__tests__/memory-cache-policy-guard.test.ts` |
| REQ-10.4 | REQ-10 | state | the in-scope mode, then the option turned off, then on again | the old file is byte-identical after the core's runs; with the option off JavaScript loads it and reconciles with the disk, files the core evicted meanwhile cause no crash and no extra deletion; with the option on again the core's index, reconciled with the disk, wins | `yarn jest src/__tests__/rust-index-modes.test.ts` |
| REQ-10.5 | REQ-10 | failure | the core refuses to start the index (cache folder unwritable) in the in-scope mode | the app falls back to the JavaScript registry for that start and says so; never two evictors | `yarn jest src/__tests__/rust-index-modes.test.ts` |
| REQ-11.1 | REQ-11 | happy | the CLI app, Release, Android emulator: a forced kill, an upgrade from a cache made by the JavaScript registry, the limit with JavaScript paused | the index matches the disk after the kill; the upgrade downloads nothing again; the limit holds | `bash scripts/acceptance/rust-index.sh cli-android` |
| REQ-11.2 | REQ-11 | boundary | the Expo app, Release, Android emulator, the same three | the same | `bash scripts/acceptance/rust-index.sh expo-android` |
| REQ-11.3 | REQ-11 | invalid | the option off, or an extractor | the cell fails: it does not pass on the JavaScript registry | `bash scripts/acceptance/rust-index.sh self-test` |
| REQ-11.4 | REQ-11 | state | both host apps, Release, iOS simulator, the same three | the same | `bash scripts/acceptance/rust-index.sh ios` |
| REQ-11.5 | REQ-11 | failure | the oldest supported systems (iOS 15.1, Android API 24) and real phones | the matrix report says not accepted with the reason | `node scripts/release/report-check.mjs index` |
| REQ-12.1 | REQ-12 | happy | the README, the changelog and the Rust README | each names the four modes, says first that the default proxy, a custom policy or delegate and an extractor keep the JavaScript registry with today's failure modes, and says the old file is left untouched | `node scripts/release/report-check.mjs index-docs` |
| REQ-12.2 | REQ-12 | boundary | the documents' order | the statement comes before any claim that a limit holds while JavaScript is busy | `node scripts/release/report-check.mjs index-docs` |
| REQ-12.3 | REQ-12 | invalid | a document that claims the limit holds in every mode | the check exits 1 | `node scripts/release/report-check.mjs self-test` |
| REQ-12.4 | REQ-12 | state | n/a: a document has no state | | n/a: a document has no state |
| REQ-12.5 | REQ-12 | failure | n/a: a missing file fails the check of REQ-12.1 | | n/a: covered by REQ-12.1 |

## Flows

| place | affordance | calls | slice |
|---|---|---|---|
| P1 | U1 video player and list | `reverseProxyURL`, then the core, which marks the video in use and counts the access | S1 |
| P1 | U2 remove video and clear cache controls | `removeCachedVideo`, `clearCache`, then the core's index commands | S2 |
| P1 | U3 cache status readout | `RNCV_CACHE_STATUS` events from the poll | S2 |
| P2 | N1 public calls and policy choice | `CacheManager`, which picks the owner of the cache folder at start | S2 |
| P2 | N2 MP4 download and prefetch | the registration call after a verified write | S2 |
| P3 | N3 migrate and reconcile at start | the core's index start | S1 |
| P3 | N4 index commands | register, remove, clear, set limit | S1 |
| P3 | N5 eviction | the built-in policy run, skipping files in use | S1 |
| P3 | N6 events | the poll queue | S1 |
| P3 | N7 server marks in use and records access | the serve path | S1 |

## Slices

| slice | reqs | files | depends_on | entry_call_site |
|---|---|---|---|---|
| S1 | REQ-1, REQ-2, REQ-3, REQ-4, REQ-5, REQ-9 | rust/src/index.rs, rust/src/lib.rs, rust/src/server.rs, rust/src/download.rs, rust/src/registry.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/tests/common/mod.rs, rust/tests/index_store.rs, rust/tests/index_policy.rs, rust/tests/index_migrate.rs, rust/Cargo.toml, rust/Cargo.lock | | `rust/src/lib.rs` serve and start entry points |
| S2 | REQ-6, REQ-7, REQ-8, REQ-10 | ios/CacheVideoHttpProxy.mm, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, src/NativeCacheVideoHttpProxy.ts, src/Libs/rustCore.ts, src/ProxyCacheManager.ts, src/Provider/PreCacheProvider.ts, src/Provider/PrefetchWindow.ts, src/Hooks/useProxyCacheProvider.tsx, src/__mock__/native-cache-video-http-proxy.js, src/__tests__/rust-index.test.ts, src/__tests__/rust-index-modes.test.ts, src/__tests__/rust-switch.test.ts, src/__tests__/rust-bookkeeping.test.ts | S1 | `src/index.tsx` through `CacheManagerProvider` |
| S3 | REQ-11, REQ-12 | example/src/App.tsx, example-expo/src/App.tsx, scripts/acceptance/rust-index.sh, scripts/release/report-check.mjs, docs/baseline/rust-index-matrix.md, README.md, CHANGELOG.md, rust/README.md | S2 | the host apps' `App.tsx` |

## Risks

| risk | answer | cut |
|---|---|---|
| RH1: custom `MemoryCachePolicyInterface` and `MemoryCacheDelegate` are public and call JavaScript on every access | they keep the JavaScript registry (mode b) and the core evicts nothing for them; no breaking removal in this run | R0 and R1 for custom policies and delegates |
| The default proxy and `rustPlayback` with a `urlKeyExtractor` keep the JavaScript registry | R0 and R1 are reported not held for them, with today's failure modes (the registry is written only at disable; a crash loses it; eviction pauses while JavaScript is busy); README, release notes and the Rust README say so first | R0 and R1 for the default proxy and for an extractor |
| RH2: MP4 and prefetch still download from JavaScript | they register through the index after a verified write (REQ-8); moving them into the core is pitch 5 | |
| RH3: choosing a database | one file written atomically by temporary file and rename; no database | |
| RH4: eviction order and the special cases fixed in 0.5.3 | the JavaScript policy tests are replayed in `index_policy` first (REQ-4.1, REQ-4.2) | |
| RH5: byte-range totals | carried over by migration and kept in the index (REQ-3.1, REQ-3.2) | |
| RH6: a damaged or unknown index | read as notice plus adoption of files by their names; the damaged file is kept (REQ-9) | |
| RH7: the JavaScript proxy still needs the JavaScript registry | nothing in it is removed; the retire step (A5) shrinks to checks and documents | removal of unused registry code |
| One owner per cache folder and start | REQ-10: in the in-scope mode the JavaScript registry does not load, evict or write; in the other three the core creates no index; if the index cannot start, JavaScript owns that start | |
| The old registry file is left untouched | the core records a migration marker in its own index and never reads the old file again; switching the option off lets JavaScript load it and reconcile | deleting the old file |
| REQ-021, REQ-043 and REQ-050 are text outside the repository | R0 to R6 of the pitch are the requirement set; the ship report says the three clauses were never compared and the maintainer owes that before publishing | comparison with the three clauses |
| D1: apps with their own cache policy | kept working, not deprecated or removed here | a breaking removal |
| D3: the JavaScript proxy is not removed | the fallback of the pitch: the index and limit apply with Rust playback on | |
| The core grows by an index | `scripts/rust/final-check.sh size-android` is run by the build slice and the figure recorded; the limit of 3145728 bytes stays | |
| The oldest supported systems have no virtual device here | reported not accepted; nothing is downloaded | oldest-system cells |
| Figures on virtual devices do not show phone performance | labelled virtual-device | phone figures |
| No-gos: new eviction policies, MP4 or prefetch in the core, a statistics API, changing cache keys or file names | not built | |
| Pitch 3 left items open (F1 revocation-list address, no secret on the JavaScript proxy, BOM playlist, a pipeline that never ran) | not this pitch's to close; the ship report lists them as still open | |
| An MP4 that JavaScript plays straight from its local path is not counted as an access by the index (the C API has no access command), and `getCachedFile()` returns `undefined` in index mode while `getCachedFileAsync()` answers from disk | reported as a known gap in the ship report; access counts stay exact for what the core serves | access counts for locally played MP4 |
| No proxy emits the `HIT` status today | REQ-7 keeps what is emitted; adding `HIT` is not this pitch | a `HIT` event |
