---
scope_id: measure-report
topology_type: CHOWDER
use_cases: [UC-05-MeasureCore, UC-06-WriteGoNoGo]
covers: [REQ-3, REQ-5, REQ-11, REQ-13, REQ-14, REQ-15]
depends_on: [ios-playback, android-playback]
allowed_file_substrate:
  - scripts/rust/measure.sh
  - src/__tests__/rust-report.test.ts
  - docs/baseline/rust-go-no-go.md
shared_substrate: []
e2e_verification_fixtures:
  - "bash scripts/rust/measure.sh"
  - "yarn jest src/__tests__/rust-report.test.ts"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| spike-measure-output | terminal | [success, error] | U7 |
| go-no-go-report | document | [success] | U9 |

## Why this slice

The measurements exist to be read in the report, so one scope makes both. It reads what the platform
scopes built and changes none of it.
