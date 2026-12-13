# Performance and what is not measured

Figures of the Rust core against the JavaScript proxy, and what has not been measured.

The Rust core and the JavaScript proxy were compared in the same Release build of `example/`, with the
JavaScript thread idle and then busy, on an Android emulator and an iOS simulator of one Mac. Median of 3
repetitions. **These are virtual devices; they say nothing about a phone, and no gain is claimed.**

| measurement (platform, thread) | JavaScript proxy | Rust core |
|---|---|---|
| time to first byte, Android idle (ms) | 32 | 31 |
| time to first byte, iOS idle (ms) | 34 | 17 |
| time to first byte, Android busy (ms) | 20 | 21 |
| time to first byte, iOS busy (ms) | 20 | 19 |
| prefetch, Android idle (segments/s) | 93.8 | 344.8 |
| prefetch, iOS idle (segments/s) | 68.2 | 303 |
| prefetch, Android busy (segments/s) | 214.3 | 555.6 |
| prefetch, iOS busy (segments/s) | 187.5 | **125** |

Where the core is worse (Android busy time to first byte, iOS busy prefetch) the report says so. The two
prefetch runs were not like for like: the JavaScript proxy wrote 3 of 10 segments. The eviction round trip is
about 300 ms with the core, against a 2000 ms timeout before the core applies its own policy. The figures and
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
