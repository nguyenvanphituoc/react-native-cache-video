# Known issues

Known limitations of the current code and the list of bugs that were found and fixed.

## Known limitations

Current, verified against the code — not a wish list. Open items of the Rust core default are in [Performance and what is not measured](performance.md).

- **A ranged cache hit answers `200` when the total size was not saved.** See
  [Byte-range status](hls-and-ranges.md#byte-range-status).
- **Sliding-window prefetch has not been run on a physical Android phone.** It was run on a physical iPhone 11
  (iOS 27.3, 2026-12-22) and on an Android emulator through the JavaScript proxy: files land, and a window slide
  cancels in-flight work. Moving the window removes no file, because the code only cancels what leaves it; eviction
  is left to the cache policy (see #49). The Rust-core prefetch path was not run this way. Android phone: #48.
- **`cancelDownload` is verified on a physical iPhone but a partial file can stay behind.** On the iPhone 11 the
  transfer stopped and the call rejected with `cancelled`, while a control download kept growing. One cancelled
  download left its partial temp file in the app's `tmp/` folder, even after a relaunch; the cause is unknown (#50).
  On Android it was checked on an emulator only.
- **Android error-path behaviour is unverified on hardware.** Since 0.8.0 downloads use the library's own
  file system and download code; the error paths were checked on an emulator only.
- **Two of the four host-app cells have a result on a real phone.** `example/` and `example-expo/` Release builds
  ran on a physical iPhone 11 (iOS 27.3, 2026-12-22): start, playback, cache growth, kill and reopen, background,
  network loss. Both apps shared one app container there, so a cold start of `example-expo/` with an empty cache
  was not shown. **Physical Android phones (#48) and the oldest supported systems, iOS 15.1 and Android API 24
  (#47), were never run**, so those cells are `not accepted`. See
  [Performance and what is not measured](performance.md).
- **The first seek on a large `.mp4` that is not cached waits for the whole download**, and a ranged read
  of an uncached MP4 can hold about twice the file in memory (measured on a Mac process only).
- **Prefetch of a master playlist follows only its first variant**, so a separate audio rendition is not
  cached by prefetch. `prefetch.runInBackground` has no effect: the provider stops the server in the
  background.
- **Index mode of the Rust core:** `getCachedFile()` returns `undefined` (use `getCachedFileAsync()`), no
  `HIT` status is emitted, and index work grows with the square of the file count, so keep a cache to a
  few thousand files.

## Known bugs


- [x] Cancel mechanism when cache evicts
- [x] Crash when entering background suddenly
- [x] Every proxy request double-dispatched when the server was started twice
- [x] Plain-text error bodies hanging the Android proxy
- [x] Origin 4xx/5xx bodies cached as if they were media
- [x] Prefetched segments invisible to byte accounting, leaked on evict
- [x] `Utils/util.ts` ↔ `Utils/cacheKeyPolicy.ts` require cycle (Metro warning)

Contributions welcome — please check the open issues for details.
