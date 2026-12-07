---
type: usecase
feature: rust-proxy-foundation
id: UC-08-SpikeMeasurements
bounded_context: local-proxy
actor: Maintainer
entities: [SpikeCore]
repositories: []
domain_events_emitted: []
tags: [A6, spike, side-branch]
depends_on: ["[[UC-07-PlayFromRustCore]]"]
status: ready
---

# Use Case: Measure the spike

## Summary
The spike shows its start time and the result of one HTTPS request made with the platform certificate verifier;
the build reports sizes per processor type and confirms 16 KB pages. Breadboard: N14, U9, N15.
Requirements: REQ-19 (input to the report).

## Steps
```
1. N12 reports the core's start time in ms → U9.
2. N14 makes one HTTPS request with the platform verifier → U9 shows ok or the failure.
3. N15 lists library size per processor type and checks 16 KB page alignment on Android.
```

## Invariants
- [INV-01] Exactly one HTTPS request; no origin client grows from it (RH2).

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `CERT_CHECK_FAILED` | the platform verifier rejects the certificate | — | U9 shows the reason |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | count HTTPS calls in the spike core | one | D1: INV-01, D4 |
| TS-ERR-CERT_CHECK_FAILED | process | request a host with an invalid certificate (on device) | U9 shows the failure | D2 |
