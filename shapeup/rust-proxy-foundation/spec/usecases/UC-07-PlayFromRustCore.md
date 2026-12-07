---
type: usecase
feature: rust-proxy-foundation
id: UC-07-PlayFromRustCore
bounded_context: local-proxy
actor: Maintainer
entities: [SpikeCore]
repositories: []
domain_events_emitted: []
tags: [A6, spike, side-branch]
depends_on: ["[[../ux-behavior]]"]
status: ready
---

# Use Case: Play the sample from a Rust core (spike)

## Summary
On a side branch never published, a maintainer taps "Play from Rust core"; the library's TurboModule starts a
Rust loopback server through hand-written bridge code; the player plays and seeks the prepared HLS sample and
one MP4 with byte ranges. Breadboard: U8, U1, N11, N12, N13, N15, S3. Requirements: REQ-7, REQ-18, REQ-27.

## Preconditions
- A Rust toolchain with Android and iOS targets; a real iPhone and a mid-range Android phone; the side branch.

## Steps
```
1. N11: spike TurboModule method places the sample folder in app storage.
2. N12: starts the Rust core through JNI (Android) or the C interface (iOS); returns port and start time.
3. N13: Rust server on 127.0.0.1 answers GET with byte ranges from the sample folder.
4. U1 plays the HLS sample and the MP4, and seeks.
5. N15: build scripts produce Android libraries with 16 KB pages and an iOS framework.
```

## Invariants
- [INV-01] Nothing of the spike reaches the published package or the release branch.
- [INV-02] The Rust server serves the prepared sample only: no playlist rewriting, no origin streaming (RH1).

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `RUST_START_FAILED` | the core fails to start | — | U9 shows the error |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | `npm pack --dry-run` on the release branch | no spike files | D1: INV-01, D4 |
| TS-INV-02 | process | request a playlist path from the Rust server | served byte-for-byte from the sample, unchanged | D1: INV-02, D4: no playlist rewriting |
| TS-ERR-RUST_START_FAILED | process | start with a missing sample folder (on device) | U9 shows the error | D2 |
