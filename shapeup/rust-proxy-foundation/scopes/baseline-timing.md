---
scope_id: baseline-timing
topology_type: LAYER_CAKE
use_cases: [UC-06-RunTimingBaseline]
covers: [REQ-6, REQ-16, REQ-17, REQ-26]
depends_on: []
allowed_file_substrate:
  - example/src/timing/**
  - example/src/components/TimingCheck.tsx
  - example/src/App.tsx
  - src/__tests__/timing-check.test.ts
  - docs/baseline/rust-proxy-foundation-baseline.md
shared_substrate: []
e2e_verification_fixtures:
  - "test -f src/__tests__/timing-check.test.ts && yarn jest src/__tests__/timing-check.test.ts"
  - "yarn typecheck"
  - "test -f docs/baseline/rust-proxy-foundation-baseline.md && grep -q 'not measured' docs/baseline/rust-proxy-foundation-baseline.md"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| run-timing-button | button | [idle, loading, success, error] | U3 |
| timing-readout | text | [idle, loading, success, error, empty] | U4 |

## Why this slice

One flow from the "Run timing" button through a proxied fetch and the cache status event to the readout,
plus the written procedure (U7) that turns it into the baseline. The numbers themselves need real phones;
this scope writes "not measured" in every cell and never a figure (REQ-17 stays not accepted without phones).
