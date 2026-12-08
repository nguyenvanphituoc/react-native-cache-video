# Rust proxy go/no-go report (provisional)

Question: is one shared Rust core feasible for this library? The spike ran on 2026-12-08 on a side
branch: a Rust core, started from the library, serves a prepared sample to `example/` on an iOS
simulator and an Android emulator. No physical phone was used.

The spike code was measured on top of commit `df438e7`, before it was committed as `154e182`. The folders named below hold the
observations; they are on the maintainer's machine and are not committed.

| Short name | Folder |
|---|---|
| iOS run | `artifacts/acceptance/20261208T100431Z-rust-ios` |
| Android run | `artifacts/acceptance/20261208T100247Z-rust-android` |
| Measurement | `artifacts/acceptance/20261208T101909Z-rust-measure` |
| Crate evidence | `rust/dist/evidence` |

## Go criteria

The three criteria were set before measuring.

| Criterion | Result | Evidence |
|---|---|---|
| A sample on the device plays and seeks on an iOS simulator and an Android emulator, served by the Rust core | pass | `artifacts/acceptance/20261208T100431Z-rust-ios`, `artifacts/acceptance/20261208T100247Z-rust-android` |
| The byte-range, 16 KB page and certificate checks all pass (limits of the certificate check below) | pass | `rust/dist/evidence`, the two runs above, `artifacts/acceptance/20261208T101909Z-rust-measure` |
| At most 3 MB (3145728 bytes) added to the stripped Release binary, for each processor type | pass | `artifacts/acceptance/20261208T101909Z-rust-measure` |

## Playback

Release builds of `example/`. In each, an HLS playlist and then an MP4 played, took a seek and
played on past the seek target. The server's request log (`rncv-requests.log`) holds `hls-playing`,
`hls-seek-ok`, `mp4-playing` and `mp4-seek-ok`, and no player error.

| Platform | Where | Also observed |
|---|---|---|
| iOS | iPhone 18 Pro simulator, iOS 27.0 | app alive after the observation window; two different frames; the library's own demo cached media; a launch without the sample rejected with `RUST_START_FAILED` |
| Android | Pixel_6_Pro emulator, API 36, arm64-v8a, page size 16384 | the same, and a build without the Rust library rejected with `RUST_START_FAILED` |

The iOS case without the Rust library was a one-off run:
`artifacts/acceptance/20261208T093406Z-rust-ios-no-library`. The simulator version is in
`environment.txt` of the measurement folder.

## Size per processor type

Android: the sum of the native libraries in a four-ABI Release APK. iOS: the stripped app executable
of an unsigned `iphoneos` Release build. Both are compared with the same app built at `df438e7`
before any spike code (`artifacts/size-baseline`). `bash scripts/rust/measure.sh` repeats the
comparison; `--build` rebuilds the apps first.

| Processor type | Baseline bytes | With Rust core bytes | Added bytes | 3 MB limit |
|---|---|---|---|---|
| arm64-v8a | 10785408 | 11836360 | 1050952 | within |
| armeabi-v7a | 7444656 | 8071176 | 626520 | within |
| x86 | 11793460 | 12783772 | 990312 | within |
| x86_64 | 11212936 | 12469384 | 1256448 | within |
| iOS arm64 | 5293480 | 6170096 | 876616 | within |

- The Rust server and certificate code were found inside every measured binary (JNI symbols on
  Android, text from the Rust sources on both platforms).
- On Android the certificate verifier also has a Kotlin part. It grows the dex files by 11624 bytes,
  once for all ABIs, and is not in the table. With it every Android row is still within the limit.
- The sample video is test content and is not counted.
- The measured builds themselves were not installed or run.
- This is the size of a core without an async HTTP stack. It says nothing about the size of a Rust
  playback implementation.

## Start time

Not measured. It needs a physical phone; a simulator or emulator figure would not stand for one.
The baseline procedure is in `docs/baseline/rust-proxy-foundation-baseline.md`.

## Byte-range answers

Pass.

- Every row of the server's answer table is tested against the file's bytes, on macOS
  (`rust/dist/evidence/test.txt`): whole file, `a-b`, `a-`, `-n`, clamped ends, 416, malformed and
  multi-part ranges, 404, paths leaving the folder, 405.
- In the apps the platform players received 206 answers for the MP4: five in the iOS run, two in the
  Android run (`rncv-requests.log` in each). The other forms of the table were not requested by a
  player.

## 16 KB pages

Pass.

- Every `LOAD` segment of `librncv_spike.so` is aligned to 16384 for arm64-v8a, armeabi-v7a, x86 and
  x86_64, and `zipalign -c -P 16` accepts the four-ABI APK (`measure.txt` and `zipalign.txt` in the
  measurement folder).
- The arm64-v8a library was loaded and served playback on an emulator with a page size of 16384
  (`device.txt` and `result.txt` in the Android run).
- The `LOAD` segments of the other native libraries in the app were not checked.

## Certificate checking

Pass for what was checked: one HTTPS request judged by the platform certificate verifier.

| Case | iOS | Android | macOS |
|---|---|---|---|
| Valid certificate accepted, inside the app | yes (`certificate.txt`, iOS run) | yes (`certificate.txt`, Android run) | - |
| Expired certificate refused | in a command-line run on the simulator, not in the app (`rust/dist/evidence/ios-simulator-probe.txt`) | not run | yes (`rust/dist/evidence/test.txt`) |

- The verifier crate is pinned to 0.6 (`rust/Cargo.toml`; 0.6.2 in `rust/Cargo.lock`), because 0.7 no
  longer carries the Android Kotlin component inside the crate.
- The macOS network test repeats a request, at most three per host, only when no certificate verdict
  came back; an accepted or refused chain is judged on the first answer
  (`rust/tests/certificate.rs`).
- With code minification temporarily on, the Android request was still accepted
  (`artifacts/acceptance/20261208T095709Z-rust-android-r8`). No run without the keep rule was made.

## Recommendation

Verdict: **go** (provisional)

All three criteria pass within the limits stated above: parts of the byte-range and certificate
checks ran only outside the apps, and nothing ran on a physical phone. This is enough to consider the
next step, Rust playback. It is not a decision to ship Rust to users.

## Needs a real phone

- Start time, and any other performance figure.
- Playback and seeking on a physical iPhone and a physical Android phone.
- The certificate request, accepted and refused, against a phone's own trust store.
- The armeabi-v7a library running at all.
- Behaviour on a phone with 16 KB pages.

## What would change the decision

Any of these turns the verdict to no-go until it is solved:

- Playback or seeking fails on a physical phone.
- A bad certificate is accepted inside an app, on either platform. Android refusal was never run.
- A processor type goes over 3 MB, for example once an async HTTP stack is added.
- A Rust library fails to load on a processor type or system version not run here.

A start time on a phone that the maintainer judges too slow would also reopen it; no limit was set
for it.

## What the spike did not include

- An async HTTP stack, so its size says nothing about the size of the next step.
- Playlist rewriting and streaming from an origin.
- Refusal of a bad certificate inside an app on a device.
- Publishing: nothing was published, and the spike branch is not to be merged.
- `example-expo/`.

## Not run

| What | State |
|---|---|
| `example-expo/` on iOS and Android | not accepted: not built or run in this spike |
| Physical phones | not accepted: none was available |
| ABIs other than arm64-v8a at run time | not accepted: the emulator is arm64-v8a; armeabi-v7a, x86 and x86_64 were only built and inspected |
| Oldest supported Android (API 24) and iOS (15.1) | not accepted: the runs used API 36 and iOS 27.0 only |
| rustfmt and clippy | not accepted: the components are not installed (`environment.txt` in the measurement folder) |
