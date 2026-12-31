# Performance and what is not measured

What was measured, of which version, and what was not. **Every figure is of a virtual device or of a Mac
process; they say nothing about a phone, and no gain is claimed.**

## The downloads of 1.0

Downloading a 600 MiB MP4 raised the peak memory of a Mac process by 5 to 6 MiB, with one reader
(`bash scripts/rust/test.sh dl_memory -- --ignored`). 0.8.1 held about 1.28 GB in the same kind of read. Not
measured on a device.

A cache of 10,000 files opens and clears in under 5 seconds each on the development machine; this is a test
of the core, not of a device.

## The figures 1.0 is compared against

The time to first byte, the memory and the cache scale of 0.8.1 are written down in
[`baseline/rust-only-1.0-baseline.md`](baseline/rust-only-1.0-baseline.md). The time to first byte of 1.0 was
not measured again on a device.

The older comparison of the 0.8.1 core with the JavaScript proxy, which 1.0 no longer has, stays in
[`baseline/rust-only-perf.md`](baseline/rust-only-perf.md).

## Not measured, or open

- Real phones, and the oldest supported systems (iOS 15.1, Android API 24): not run, so those cells are
  `not accepted`.
- A far seek on a large `.mp4` that is not cached waits until the download reaches it; the wait was not
  measured on a device.
- `prefetch.runInBackground` has no effect: the provider stops the server when the app goes to the
  background.
- Prefetch of a master playlist follows only its first variant, so a separate audio rendition is not cached
  by prefetch.
