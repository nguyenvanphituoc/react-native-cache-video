---
type: usecase
feature: rust-proxy-foundation
id: UC-09-GoNoGoReport
bounded_context: local-proxy
actor: Maintainer
entities: [GoNoGoReport]
repositories: []
domain_events_emitted: []
tags: [A7, report]
depends_on: ["[[UC-06-RunTimingBaseline]]", "[[UC-08-SpikeMeasurements]]"]
status: ready
---

# Use Case: Write the go/no-go

## Summary
The maintainer writes the go/no-go for pitch 2 from the spike measurements and the baseline. Breadboard: U10.
Requirements: REQ-8, REQ-19.

## Steps
```
1. One section per item: size per processor type, start time, byte-range answers, 16 KB pages, certificate checking.
2. Each section cites its measurement; a missing measurement reads "not measured".
3. A recommendation: go, no-go, or "no decision: spike not run" when the spike data is missing.
```

## Invariants
- [INV-01] The recommendation is go or no-go only when every item has a measurement.

## Error Cases
_None._

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | read the report with an item unmeasured | recommendation reads "no decision: spike not run" | D1: INV-01 |
