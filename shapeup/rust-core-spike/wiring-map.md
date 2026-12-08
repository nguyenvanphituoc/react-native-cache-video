---
schema_version: 1
feature: rust-core-spike
entry_point: src/index.tsx
---

# Wiring map

## Wiring

| use_case | engine | wiring_seam | entry_call_site | affordance |
|---|---|---|---|---|
| UC-01-ServeSampleRanges | rust/src/lib.rs | C and JNI entry points called by the platform modules of `rustSpikeStart` | src/index.tsx — export of the native method | U1 spike player (P1) reads from it |
| UC-02-StartFromSpikeScreen | src/NativeCacheVideoHttpProxy.ts | new specification method, re-exported from the root | src/index.tsx — `rustSpikeStart` export | U5 "Play from Rust core" (P5), U6 readout |
| UC-03-PlayOnIos | ios/CacheVideoHttpProxy.mm | module method calls the C interface of the linked framework | src/index.tsx — `rustSpikeStart` export | U1 plays and seeks on the iOS simulator |
| UC-04-PlayOnAndroid | android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt | module method calls JNI after loading the shared library | src/index.tsx — `rustSpikeStart` export | U1 plays and seeks on the Android emulator |
| UC-05-MeasureCore | scripts/rust/measure.sh | maintainer runs it in a terminal | none in the library: a command-line step | U7 size and page output (P3) |
| UC-06-WriteGoNoGo | docs/baseline/rust-go-no-go.md | written from the evidence | none in the library: a document | U9 report (P6) |

## Deviations

- UC-05 and UC-06 are a script and a document; they do not attach to the library's entry point.
- The example app screen that calls the export is `example/src/App.tsx`.
