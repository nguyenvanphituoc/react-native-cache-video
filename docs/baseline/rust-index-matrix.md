# Cache index of the Rust core: what was run

Written from the runs of `bash scripts/acceptance/rust-index.sh` on 2026-12-12 and checked by
`node scripts/release/report-check.mjs index`. Every figure is from a Release build on a virtual
device (virtual-device): an Android emulator (API 36, Google APIs image, arm64) and an iOS simulator
(iOS 27.0, an iPhone). Nothing here says how a phone behaves. The evidence folders are under
`artifacts/acceptance/` on the machine that ran them and are not committed.

The core in these builds is the check core (`RNCV_LOCAL_ORIGINS=1`), because the test origin is on
`127.0.0.1`, which the shipped core refuses. The script builds the shipped core again when it ends, so
`rust/dist` holds the shipped core (no loopback allowance) and, for iOS, headers and a static library
that have the index.

## The mode that was observed

`rustPlayback` on, no `urlKeyExtractor`, a built-in policy (`LFUPolicy` for the upgrade and the kill,
`LFUSizePolicy` for the limit). The other three modes (default proxy, custom policy or delegate,
`urlKeyExtractor`) keep the JavaScript registry and are not observed here, except that the first step
of each cell runs the default proxy to make the cache the upgrade starts from. The app reports which
owner each start chose (`RNCV_CACHE_INDEX_NOTICE`, `core-index` or `js-registry`) and a cell fails when
the option is off, an extractor is set, or the owner is not `core-index`.

## Cells

| cell | app | platform | system | result | evidence or reason |
|---|---|---|---|---|---|
| index cli-android newest | example | android | newest | accepted | artifacts/acceptance/20261212T033924Z-rust-index-cli-android |
| index cli-android oldest | example | android | oldest | not accepted | no virtual device of the oldest system (API 24) is installed; nothing was run |
| index expo-android newest | example-expo | android | newest | accepted | artifacts/acceptance/20261212T034153Z-rust-index-expo-android |
| index expo-android oldest | example-expo | android | oldest | not accepted | no virtual device of the oldest system (API 24) is installed; nothing was run |
| index cli-ios newest | example | ios | newest | accepted | artifacts/acceptance/20261212T033357Z-rust-index-cli-ios |
| index cli-ios oldest | example | ios | oldest | not accepted | no virtual device of the oldest system (iOS 15.1) is installed; nothing was run |
| index expo-ios newest | example-expo | ios | newest | accepted | artifacts/acceptance/20261212T033357Z-rust-index-expo-ios |
| index expo-ios oldest | example-expo | ios | oldest | not accepted | no virtual device of the oldest system (iOS 15.1) is installed; nothing was run |

## Observations

| observation | app | platform | result | evidence or reason |
|---|---|---|---|---|
| upgrade | example | android | accepted | artifacts/acceptance/20261212T033924Z-rust-index-cli-android |
| limit | example | android | accepted | artifacts/acceptance/20261212T033924Z-rust-index-cli-android |
| kill | example | android | accepted | artifacts/acceptance/20261212T033924Z-rust-index-cli-android |
| upgrade | example-expo | android | accepted | artifacts/acceptance/20261212T034153Z-rust-index-expo-android |
| limit | example-expo | android | accepted | artifacts/acceptance/20261212T034153Z-rust-index-expo-android |
| kill | example-expo | android | accepted | artifacts/acceptance/20261212T034153Z-rust-index-expo-android |
| upgrade | example | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-cli-ios |
| limit | example | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-cli-ios |
| kill | example | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-cli-ios |
| upgrade | example-expo | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-expo-ios |
| limit | example-expo | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-expo-ios |
| kill | example-expo | ios | accepted | artifacts/acceptance/20261212T033357Z-rust-index-expo-ios |
| real iPhone and Android phone | | phones | not accepted | cut at betting: only virtual devices were used, nothing was run on a real iPhone or Android phone |

## What each observation is

Each cell installs the Release app fresh and runs five launches against one test origin, with one
snapshot of the app's cache folder (file names and sizes, the index file, a hash of the old registry
file) after each.

- **upgrade.** Launch 1 runs the default proxy (option off, `LFUPolicy` of 20) and plays two HLS videos
  and an MP4; the JavaScript registry file is written when the provider stops. Launch 2 turns the option
  on with the origin cut (`/__mode?set=stopped`) and plays the same videos. It passes when all three play
  and seek, the origin saw no request for a `.ts`, `.m4s` or `.mp4` file in that time, the index lists
  every file launch 1 cached (3 videos, 23 files, 7060397 bytes) and the registry file hash is the same
  before and after.
- **limit.** The three cached videos (7060397 bytes) fit in the 8 MB limit of `LFUSizePolicy`. A fourth
  video (fMP4, about 2.4 MB) is played from the origin in slow mode, and the app blocks its JavaScript
  thread for 40 s in a busy loop right after the player started. The app sent no report between the
  moment it said it blocks and the moment it said it was back. While it was blocked the origin sent the
  new video's segments, the snapshot taken 7 s after the last of them showed 3 videos, 34 files and
  7051240 bytes (limit 8388608), and files of an earlier video were gone: the sum of what was cached and
  what the origin sent was over the limit, so something had to be evicted, and the core did it.
- **kill.** The origin is slow (the 1080p test video, about 8 s a segment). The script waits until a
  `*.core.part` file is in the cache folder, then kills the app's process with `kill -9` (on Android as
  root inside the emulator; on iOS the simulator's process on this Mac). `kill.txt` of each run records
  the process id and that it was gone. The snapshot after the kill shows the part file; the next launch
  shows no part file, and the index lists exactly the files on disk (35 files, 4 videos, 7051493
  bytes) and no entry without a file.

A real cell with the option off (`RNCV_RUN_CORE=0`, cli-android) ended in FAIL:
`artifacts/acceptance/20261212T034431Z-rust-index-cli-android`: the cache owner was the JavaScript
registry, there was no index file, and nothing was evicted by the core. `rust-index.sh self-test` also
fails a run with the option off, with an extractor, with a custom policy, with a media file asked for
again, with a changed registry file, with an app that reported while blocked, with more bytes than the
limit, with no part file at the kill, with a process asked to stop, and with an index that does not
match the disk.

## Not accepted, and what this report does not say

- **The oldest supported systems (iOS 15.1, Android API 24)** have no virtual device on this machine.
  Not run.
- **Real phones.** Not run. The limit, the kill and the upgrade were observed only on virtual devices.
- **The count limit of `LFUPolicy` while JavaScript is blocked** is covered by the core's own tests
  (`cargo test --test index_policy`), not by a device cell. The device cell uses the size limit, because
  with a count limit the eviction happens when the new video is first written, which is before the
  thread can be blocked.
- **The default proxy, a custom policy or delegate and a `urlKeyExtractor`** keep the JavaScript registry
  and were not observed through the index: the cell only proves it fails when it runs in one of those
  modes.
- **Cache status events.** No proxy emits `HIT` today, so no cell observes it.
- **REQ-021, REQ-043 and REQ-050** (clauses held outside this repository) were never compared.
- **Known gaps of the index mode**, none of which a cell covers: an MP4 played straight from its local
  path is not counted as an access; `getCachedFile()` returns `undefined` in the index mode.
- The open items of the Rust core release (the revocation-list address on Android, no secret on the
  JavaScript proxy, the playlist with a byte-order mark, the publish workflow that never ran) stay open.
- **Figures are virtual-device figures.** The sizes above come from deterministic test videos and say
  nothing about phone performance.
