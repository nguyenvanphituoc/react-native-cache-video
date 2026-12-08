---
type: usecase
feature: rust-core-spike
id: UC-06-WriteGoNoGo
actor: Admin
status: accepted
---

# Use Case: write the provisional go/no-go

## Summary
The report applies the three go criteria set before measuring, names what still needs a real phone,
and says which result would change the decision.

## Steps
1. Record, with the evidence folder of each: playback per platform, byte ranges, 16 KB pages,
   certificate check, size per processor type.
2. Apply the three criteria.
3. Name what needs a real phone, what would change the decision, and what this spike did not include
   (an async HTTP stack, so its size says nothing about pitch 2's size; refusal of a bad certificate
   if it was not shown on a device; `example-expo/`).

## Invariants
- [INV-01] No simulator or emulator timing appears as a performance figure.
- [INV-02] Every value in the report comes from a stored observation.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `NOT_MEASURED` | a criterion was not run | - | written as `not measured` with the reason; verdict cannot be `go` |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | scan the report for time units next to numbers | no timing figure | D1: INV-01 |
| TS-INV-02 | process | follow each cited evidence folder | it exists and holds the value | D1: INV-02 |
| TS-ERR-NOT_MEASURED | test | check each criterion row | has `pass`, `fail` or `not measured`; any `not measured` forbids `go` | D2 |
| TS-REQ-sections | test | read the report | size, start time (`not measured`, needs a phone), byte ranges, 16 KB pages, certificates, recommendation, needs-a-phone, what would change the decision | D3 |
