---
type: usecase
feature: rust-core-spike
id: UC-03-PlayOnIos
actor: Admin
status: accepted
---

# Use Case: the sample plays and seeks on an iOS simulator

## Summary
A Release build of `example/` on an iOS simulator starts the Rust core from the library and plays and
seeks both samples from it.

## Steps
1. Build the Rust core for iOS (simulator and device) as a framework the pod links.
2. Implement `rustSpikeStart` in the iOS module with a hand-written C interface.
3. Build `example/` in Release, install, launch, observe at least 30 seconds.
4. Read the request log from the app container and take two screenshots.

## Invariants
- [INV-01] The existing proxy of the library still starts and serves as before.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `RUST_START_FAILED` | library or sample missing | - | the call rejects |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | in the same iOS run, look for the library's cache files | the existing demo still caches media | D1: INV-01 |
| TS-ERR-RUST_START_FAILED | process | read the iOS module code path for a missing sample | rejects with this code | D2 |
| TS-REQ-playback | process | run the iOS play script | marks `hls-playing`, `hls-seek-ok`, `mp4-playing`, `mp4-seek-ok`; a 206 answer in the log; certificate `ok`; app still alive; two different frames | D3 |
