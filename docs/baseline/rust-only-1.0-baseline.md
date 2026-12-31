# Baseline of version 0.8.1 for the 1.0 release

The figures of the 0.8.1 Rust core that 1.0 is compared against. **They are of virtual devices or of a Mac process;
they say nothing about a phone.** `node scripts/lint/ci-check.mjs` fails when one of the four required rows is
missing, or when a row says `not measured` without a reason.

| figure | value | how measured, or why not |
|---|---|---|
| memory rise, 600 MiB MP4 download | about 1.28 GB held | ranged read of an uncached MP4 by a Mac process, as recorded in [performance.md](../performance.md); not repeated for this page |
| time to first byte | 17 ms on Android, 17 ms on iOS with JavaScript idle; 20 ms and 81 ms with it busy | median of 3, a 1080p HLS playlist nobody had cached, Release build of `example/` on an emulator and a simulator, 2026-12-13 ([rust-only-perf.md](rust-only-perf.md)) |
| open a cache of 10,000 files | 46 ms | median of 3 on 2026-12-31: `cargo test --release --test index_scale ten_thousand -- --nocapture` in `rust/`, 8-byte files, Apple M4, macOS 27.2.1 |
| clear a cache of 10,000 files | 360 ms | the same 3 runs |
| memory rise, 600 MiB MP4 download, on a device | not measured | no run of 0.8.1 read the memory of an app on a device |
| time to first byte on a real phone | not measured | no phone was available: the 0.8.1 cells for real phones are `not accepted` |
| 10,000-file times on a device | not measured | the scale test runs on the development machine only; no host app fills a cache that large |

The core's sources at the time of the runs were those of the `v0.8.1` tag.

## What 1.0 is held to

- Downloading a 600 MiB MP4 raises memory by at most 64 MiB.
- Time to first byte, with JavaScript idle, is not worse than the figure above by more than the spread of its runs.
- Opening and clearing a cache of 10,000 files each take under 5 seconds.
