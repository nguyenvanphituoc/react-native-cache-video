# Rust core spike

Spike only: not part of the published package. Build with the scripts in `scripts/rust/`
(`test.sh`, `build.sh android`, `build.sh ios`, `sample.sh`). Plain `cargo build` does not produce
the app libraries.

## What the scripts produce (all ignored by git)

| Path | Content |
|---|---|
| `rust/.sample/` | the folder to serve: it holds `sample/index.m3u8`, the segments and `sample/video.mp4` |
| `rust/dist/android/jniLibs/<abi>/librncv_spike.so` | four ABIs, 16 KB aligned |
| `rust/dist/android/maven/` | Maven repository with the certificate verifier's Kotlin component |
| `rust/dist/ios/RncvSpike.xcframework` | static library and `rncv_spike.h`, device and simulator |
| `rust/dist/evidence/` | text output of the last runs |

Inside an app, copy the sample so that the folder given to `start` contains `sample/`.

## Android

- Kotlin object `com.cachevideo.RustSpikeNative`; the signatures are at the top of `src/android.rs`.
- Call `init(applicationContext)` once before `certificate`. Without it, `certificate` returns
  `failed: certificate verifier not initialised`.
- Gradle: add `rust/dist/android/maven` as a Maven repository (the app that resolves the dependency
  needs it too) and `implementation "rustls:rustls-platform-verifier:0.1.1"`.
- R8 rule: `-keep, includedescriptorclasses class org.rustls.platformverifier.** { *; }`
- `start` returns the port, or -1 (argument), -2 (sample not found), -3 (no server).

## iOS

- C interface in `include/rncv_spike.h`.
- Link the xcframework and the `Security` and `CoreFoundation` frameworks.

## Behaviour worth knowing

- Every answer carries `Connection: close`.
- A request is logged when its answer ends: a transfer a player has paused appears later.
- `HEAD` ignores `Range`.
- The MP4 keeps its index after the media, so a player has to ask for a byte range.
