---
schema_version: 1
feature: rust-proxy-foundation
source: shapeup/rust-proxy-foundation/shaping/shaping.md
---

# Requirements registry — rust-proxy-foundation

Atomic clauses from the committed pitch `shapeup/rust-proxy-foundation/shaping/shaping.md`. Ids are frozen.
A pitch clause `R<n>` keeps `REQ-<n>`; split parts and clauses from the pitch's Parts section take numbers
above the highest `R<n>` (R8). The `REQ-0nn` numbers the pitch quotes in brackets belong to the programme's
feature breakdown in `docs/planning/v1/` and are recorded in the note column only.

| REQ-id | clause (verbatim) | source | status | note |
|---|---|---|---|---|
| REQ-0 | Another device on the same network cannot reach the proxy. | shaping.md R0 | covered | breakdown REQ-001; needs a second device to prove |
| REQ-1 | The app does not announce itself on the local network | shaping.md R1 (split 1/2) | covered | breakdown REQ-002 |
| REQ-9 | iOS shows no Local Network prompt. | shaping.md R1 (split 2/2) | covered | breakdown REQ-002; observable on device only |
| REQ-2 | Simultaneous requests each get their own response | shaping.md R2 (split 1/3) | covered | breakdown REQ-003 |
| REQ-10 | with no crash | shaping.md R2 (split 2/3) | covered | breakdown REQ-003 |
| REQ-11 | and no busy waiting. | shaping.md R2 (split 3/3) | covered | breakdown REQ-003 |
| REQ-3 | A request type nothing serves is refused at once | shaping.md R3 (split 1/2) | covered | breakdown REQ-044 |
| REQ-12 | and never stays open. | shaping.md R3 (split 2/2) | covered | breakdown REQ-044 |
| REQ-4 | No cached file is named after a raw web address | shaping.md R4 (split 1/2) | covered | breakdown REQ-045 |
| REQ-13 | and none is written outside the cache folder. | shaping.md R4 (split 2/2) | covered | breakdown REQ-045 |
| REQ-5 | An app on 0.5.1 upgrades with no code change | shaping.md R5 (split 1/3) | covered | breakdown REQ-014 |
| REQ-14 | and keeps its cache | shaping.md R5 (split 2/3) | covered | breakdown REQ-016; unsafe custom keys re-download once (pitch Assumptions) |
| REQ-15 | the fixes release on their own, ahead of the Rust work. | shaping.md R5 (split 3/3) | covered | breakdown REQ-014 |
| REQ-6 | Baseline numbers are recorded on 0.5.1 | shaping.md R6 (split 1/3) | covered | breakdown REQ-030 |
| REQ-16 | and on the fixed version | shaping.md R6 (split 2/3) | covered | breakdown REQ-030 |
| REQ-17 | on a real iPhone and a mid-range Android phone: time to first byte, JavaScript memory while scrolling, peak memory on 1080p HLS, cache hit rate. | shaping.md R6 (split 3/3) | covered | breakdown REQ-030; real phones required |
| REQ-7 | A video held on the phone plays and seeks on both phones | shaping.md R7 (split 1/2) | covered | breakdown REQ-029; real phones required |
| REQ-18 | served by a Rust core started from the library. | shaping.md R7 (split 2/2) | covered | breakdown REQ-029; Rust toolchain required |
| REQ-8 | A written go/no-go | shaping.md R8 (split 1/2) | covered | breakdown REQ-029 |
| REQ-19 | covers size per processor type, start time, byte-range answers, 16 KB memory pages and certificate checking. | shaping.md R8 (split 2/2) | covered | breakdown REQ-029 |
| REQ-20 | the service name is still accepted and ignored. | shaping.md Parts A1 | covered | public `start(port, serviceName)` keeps its signature |
| REQ-21 | Android refuses everything except `GET` and `HEAD` natively | shaping.md Parts A2 | covered | breadboard N3: `HEAD` forwarded as `GET` |
| REQ-22 | iOS keeps passing other types to the library, which refuses those no handler matches. | shaping.md Parts A2 | covered | pitch RH7, RH8 |
| REQ-23 | waiting requests answered on stop | shaping.md Parts A2 | covered | both platforms (breadboard N5) |
| REQ-24 | a request whose cache key cannot be derived is refused | shaping.md Parts A3 | covered | breadboard N8: 400 |
| REQ-25 | safe custom names are unchanged and unsafe ones are hashed. | shaping.md Parts A3 | covered | pitch RH5 |
| REQ-26 | A5 Baseline — a written measurement procedure on the example app | shaping.md Parts A5 | covered | breadboard U3, U4, U7 |
| REQ-27 | on a side branch that is never published | shaping.md Parts A6 | covered | no-go: publishing Rust binaries in the npm package |
