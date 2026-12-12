# The Rust core as the default engine: device matrix

Release builds of `example/` and `example-expo/` on an iOS simulator and an Android emulator, one cell at a
time (`bash scripts/acceptance/rust-only.sh <platform> <app>`), both apps passing the same `config` from
`CoreOnlyPanel.tsx`: a limit of 2 videos and a policy function of the app. A Debug build is never evidence. A cell
that could not be run is `not accepted` with the reason, never a pass. The evidence folders are in
`artifacts/acceptance/` and are not committed.

## Cells

| cell | app | platform | system | result | evidence or reason |
|---|---|---|---|---|---|
| core-only example android | example | android | newest | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| core-only example android | example | android | oldest | not accepted | no virtual device of the oldest system is installed |
| core-only example ios | example | ios | newest | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| core-only example ios | example | ios | oldest | not accepted | no virtual device of the oldest system is installed |
| core-only example-expo android | example-expo | android | newest | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| core-only example-expo android | example-expo | android | oldest | not accepted | no virtual device of the oldest system is installed |
| core-only example-expo ios | example-expo | ios | newest | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| core-only example-expo ios | example-expo | ios | oldest | not accepted | no virtual device of the oldest system is installed |

## Observations

| observation | app | platform | result | evidence or reason |
|---|---|---|---|---|
| HLS plays | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| MP4 plays | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| MP4 through the core | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| policy picks victims | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| protect keeps a video | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| fallback event with JS busy | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| log shown | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| dump shown | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| explainKey shown | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| option removed banner | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| background then foreground | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| kill and reopen | example | android | accepted | artifacts/acceptance/20261212T141842Z-rust-only-example-android |
| HLS plays | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| MP4 plays | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| MP4 through the core | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| policy picks victims | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| protect keeps a video | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| fallback event with JS busy | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| log shown | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| dump shown | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| explainKey shown | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| option removed banner | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| background then foreground | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| kill and reopen | example | ios | accepted | artifacts/acceptance/20261212T141702Z-rust-only-example-ios |
| HLS plays | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| MP4 plays | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| MP4 through the core | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| policy picks victims | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| protect keeps a video | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| fallback event with JS busy | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| log shown | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| dump shown | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| explainKey shown | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| option removed banner | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| background then foreground | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| kill and reopen | example-expo | android | accepted | artifacts/acceptance/20261212T140723Z-rust-only-example-expo-android |
| HLS plays | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| MP4 plays | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| MP4 through the core | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| policy picks victims | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| protect keeps a video | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| fallback event with JS busy | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| log shown | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| dump shown | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| explainKey shown | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| option removed banner | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| background then foreground | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| kill and reopen | example-expo | ios | accepted | artifacts/acceptance/20261212T140431Z-rust-only-example-expo-ios |
| real iPhone and Android phone | | | not accepted | cut at betting: virtual devices only |

## Limits

- Virtual devices only; no real phone was used.
- The oldest supported systems are not run: no virtual device of them is installed.
- An MP4 plays through `reverseProxyURL`: the player gets an address on the core port and the app's log shows the
  core's request for it (`MP4 through the core`). Which ranges the player asked for is not read; the core's range
  handling and single flight are covered by `cargo test --test mp4`.
- The screen is observed by screenshots (`screen-main.png`) and by what the app reports from what it renders; the
  figures of `docs/baseline/rust-only-perf.md` are measured by `scripts/acceptance/rust-compare.sh`.
