---
type: usecase
feature: rust-proxy-foundation
id: UC-06-RunTimingBaseline
bounded_context: local-proxy
actor: Maintainer
entities: [BaselineRun]
repositories: []
domain_events_emitted: [RNCV_CACHE_STATUS]
tags: [A5, baseline]
depends_on: ["[[../ux-behavior]]"]
status: ready
---

# Use Case: Record the baseline

## Summary
A maintainer presses "Run timing" in the example app and records time to first byte and cache hit/miss; a
written procedure says how to collect the four baseline numbers on real phones for 0.5.1 and the patch.
Breadboard: U3, U4, U7, N9, N10, S4. Requirements: REQ-6, REQ-16, REQ-17, REQ-26.

## Preconditions
- Example app running with the proxy ready (U2).

## Input
```typescript
interface TimingInput { proxiedUrl: string }
```

## Steps
```
1. Tap U3 (enabled only when the server is ready).
2. Fetch the proxied address; record ms to first byte and total ms (N9).
3. Read hit/miss from RNCV_CACHE_STATUS for that request (N10).
4. Show the result in U4 (S4).
5. The baseline report (U7) holds the procedure and one table per phone and version; cells read "not measured"
   until filled from a real phone.
```

## Output
```typescript
interface TimingResult { firstByteMs: number; totalMs: number; cache: 'hit' | 'miss' }
```

## System Flow
```
[U3] → [N9 timing check] → [N3 proxy] → origin or cache → [N10 RNCV_CACHE_STATUS] → [U4]
```

## Invariants
- [INV-01] The readout and the report never show a number that was not measured.
- [INV-02] The timing check uses only the library's public API.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `TIMING_FAILED` | the fetch fails or the server is not ready | — | U4 shows the message, no numbers |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | jest: the timing helper with a failing fetch | returns an error, no numbers | D1: INV-01, D2: TIMING_FAILED |
| TS-INV-02 | process | the example app typechecks against the package root import | exit 0 | D1: INV-02 |
| TS-NOGO-01 | process | report numbers on real phones (manual) | without real phones, every number cell reads "not measured"; REQ-17 reported not accepted | D4: pitch RH4 (no automated measurement tooling) |
