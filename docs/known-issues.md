# Known issues

Known limitations of the current code and the list of bugs that were found and fixed.

## Known limitations

Current, verified against the code — not a wish list. Open items of the Rust core default are in [Performance and what is not measured](performance.md).

- **A ranged cache hit answers `200` when the total size was not saved.** See
  [Byte-range status](hls-and-ranges.md#byte-range-status).
- **Sliding-window prefetch has not been run on a physical device.** The 2026-07-26 iOS smoke
  symptom (playlists warming, first N segments never landing) *was* root-caused and fixed — see
  [Master playlists](hls-and-ranges.md#master-playlists) — and verified end-to-end against a live CDN, but not yet
  on real hardware with the library's own native download doing the I/O.
- **`cancelDownload` fidelity is unverified on real iOS devices.** Cancellation
  is correct at the library's own seam; whether the underlying transfer actually stops is untested
  on hardware.
- **Android error-path behaviour is unverified on hardware.** Since 0.8.0 downloads use the library's own
  file system and download code; the error paths were checked on an emulator only.
- **Real phones and the oldest supported systems (iOS 15.1, Android API 24) were never run**, so those
  cells are `not accepted`. See [Performance and what is not measured](performance.md).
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
