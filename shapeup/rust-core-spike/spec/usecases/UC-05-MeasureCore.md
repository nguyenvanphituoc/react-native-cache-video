---
type: usecase
feature: rust-core-spike
id: UC-05-MeasureCore
actor: Admin
status: accepted
---

# Use Case: measure size and page alignment

## Summary
A script reports, per processor type, how much the stripped Release app binary grows with the Rust
core, and whether its Android libraries are ready for 16 KB pages.

## Steps
1. Read the baseline: a Release build of `example/` made before any spike code.
2. Build the same apps with the Rust core and its certificate check linked and called.
3. Android: for each processor type, compare the sum of the stripped native libraries in the APK.
4. iOS: compare the stripped app executable of an unsigned `iphoneos` build (arm64).
5. Check every `LOAD` segment of the Rust libraries is aligned to 16384, and the APK alignment.

## Invariants
- [INV-01] A processor type that was not built is reported as `not measured`, never as 0.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `BASELINE_MISSING` | no baseline to compare with | - | exit not 0, says so |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | run the script with one ABI's build absent | that row reads `not measured` | D1: INV-01 |
| TS-ERR-BASELINE_MISSING | process | point the script at an empty baseline folder | exit not 0, `BASELINE_MISSING` | D2 |
| TS-REQ-table | process | run the script | rows for arm64-v8a, armeabi-v7a, x86, x86_64 and iOS arm64, with bytes added against the 3 MB limit and the alignment | D3 |
