# Performance and what is not measured

Figures of the Rust core against the JavaScript proxy, and what has not been measured.

The Rust core and the JavaScript proxy were compared in the same Release build of `example/`, with the
JavaScript thread idle and then busy, on an Android emulator and an iOS simulator of one Mac. Median of 3
repetitions. **These are virtual devices; they say nothing about a phone, and no gain is claimed.**

| measurement (platform, thread) | JavaScript proxy | Rust core |
|---|---|---|
| time to first byte, Android idle (ms) | 32 | 17 |
| time to first byte, iOS idle (ms) | 34 | 17 |
| time to first byte, Android busy (ms) | 20 | 20 |
| time to first byte, iOS busy (ms) | 20 | 81 |
| prefetch, Android idle (segments/s) | 100 | 625 |
| prefetch, iOS idle (segments/s) | 66.7 | 588.2 |
| prefetch, Android busy (segments/s) | 150 | 526.3 |
| prefetch, iOS busy (segments/s) | 31.6 | 100 |

Where the core is worse (iOS busy time to first byte: 81 against 20 ms) the report says so. Both platforms were measured again on 2026-12-13. Busy figures vary a lot between repetitions (the core's busy time to first byte on iOS was 97, 20 and 81 ms; the busy JavaScript-proxy prefetch on Android ran at 31 segments/s against 150 and 167), so only the idle rows are the bar and small differences are noise. The two
prefetch runs were not like for like: the JavaScript proxy wrote 3 of 10 segments. The eviction round trip is
about 216 ms on Android and 343 ms on iOS with the core (iOS repetitions: 343, 2 and 505 ms), against a 2000 ms timeout before the core applies its own policy. The figures and
their method are in [`baseline/rust-only-perf.md`](baseline/rust-only-perf.md); the cells of the
device matrix are in [`baseline/rust-only-matrix.md`](baseline/rust-only-matrix.md).

**Not measured, or open:**

- Real phones, and the oldest supported systems (iOS 15.1, Android API 24): not run, so those cells are
  `not accepted`.
- The first seek on a large `.mp4` that is not cached waits for the whole download. A ranged read of an
  uncached MP4 held about twice the file size in memory in a measurement on a Mac process (600 MiB became
  1.28 GB); not measured on a device. Keep very large MP4s in mind.
- `prefetch.runInBackground` has no effect: the provider stops the server when the app goes to the
  background.
- Prefetch of a master playlist follows only its first variant, so a separate audio rendition is not cached
  by prefetch.
