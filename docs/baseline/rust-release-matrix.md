# Rust core: Release matrix

What was observed with `rustPlayback` on, in Release builds of both host apps, on the virtual devices of this
Mac: an Android emulator (API 36, `RNCV_Root_API_36`) and an iOS simulator (iOS 27.0, iPhone 18 Pro Max). Android
Release builds have minification on. A cell that could not be run is **not accepted**, with the reason, never a
pass. Evidence is under `artifacts/acceptance/<run>/` (not committed; each run's `result.txt` holds its checks).

How the cells were run: `bash scripts/acceptance/rust-cells.sh <cli-android|expo-android|cli-ios|expo-ios>`
(play and seek four sources, the cache, prefetch, remove, clear and offline), `bash scripts/rust/stop-check.sh
<cert-android|cert-ios>` (a public HTTPS stream and a self-signed origin), with a check core that may fetch from
the local test origin (`RNCV_LOCAL_ORIGINS=1`; the packed core never has it).

## Cells

`example` is the React Native CLI app, `example-expo` the Expo app. `newest` is the system installed here.

| cell | app | platform | system | result | evidence or reason |
|---|---|---|---|---|---|
| c1 | example | android | newest | accepted | artifacts/acceptance/20261211T175850Z-rust-cli-android |
| c2 | example | android | oldest | not accepted | no virtual device of the oldest supported system (Android 7.0, API 24) is installed; nothing was downloaded |
| c3 | example | ios | newest | accepted | artifacts/acceptance/20261211T182617Z-rust-cli-ios |
| c4 | example | ios | oldest | not accepted | no virtual device of the oldest supported system (iOS 15.1) is installed; nothing was downloaded |
| c5 | example-expo | android | newest | accepted | artifacts/acceptance/20261211T180151Z-rust-expo-android |
| c6 | example-expo | android | oldest | not accepted | no virtual device of the oldest supported system (Android 7.0, API 24) is installed; nothing was downloaded |
| c7 | example-expo | ios | newest | accepted | artifacts/acceptance/20261211T183107Z-rust-expo-ios |
| c8 | example-expo | ios | oldest | not accepted | no virtual device of the oldest supported system (iOS 15.1) is installed; nothing was downloaded |

## Observations

Playback and seeking are those of the cells above (four sources: master playlist, MPEG-TS, fragmented MP4 and
byte-range playlists; each played to 9 seconds, sought to 13 seconds and played on, through the core's own
address, with the core's log showing the requests and no request reaching the JavaScript proxy). The
certificates are those of the `stop-check.sh` runs.

| observation | platform | result | evidence or reason |
|---|---|---|---|
| playback | android | accepted | artifacts/acceptance/20261211T175850Z-rust-cli-android and artifacts/acceptance/20261211T180151Z-rust-expo-android |
| seeking | android | accepted | artifacts/acceptance/20261211T175850Z-rust-cli-android and artifacts/acceptance/20261211T180151Z-rust-expo-android |
| public certificate accepted | android | accepted | artifacts/acceptance/20261211T182042Z-rust-cert-android |
| self-signed certificate refused | android | accepted | artifacts/acceptance/20261211T182042Z-rust-cert-android |
| playback | ios | accepted | artifacts/acceptance/20261211T182617Z-rust-cli-ios and artifacts/acceptance/20261211T183107Z-rust-expo-ios |
| seeking | ios | accepted | artifacts/acceptance/20261211T182617Z-rust-cli-ios and artifacts/acceptance/20261211T183107Z-rust-expo-ios |
| public certificate accepted | ios | accepted | artifacts/acceptance/20261211T183356Z-rust-cert-ios |
| self-signed certificate refused | ios | accepted | artifacts/acceptance/20261211T183356Z-rust-cert-ios |
| real iPhone and Android phone | phones | not accepted | cut at betting: only virtual devices were run |

## What this does not show

- The oldest supported systems (iOS 15.1, Android API 24) were never run; a bug that only they show is not
  found.
- Real phones were never run. The figures of `rust-release-comparison.md` are of virtual devices.
- The cells, the self-signed refusal and the Release builds are with a check core that may fetch from
  `127.0.0.1`. The core that ships has no such allowance, so the apps could not play the local test origin with
  it; its own run is the consumer cells (`scripts/release/consumer-check.sh`), which play a public stream.
- The simulator and emulator share this Mac: runs were one at a time.
