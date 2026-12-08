---
scope_id: runtime-checks
topology_type: LAYER_CAKE
use_cases: [UC-02-RunStopCheck, UC-03-CheckNetworkRefusal]
covers: [REQ-1, REQ-6, REQ-8]
depends_on: [release-runs]
allowed_file_substrate:
  - example/src/**
  - scripts/acceptance/stop-check.sh
  - scripts/acceptance/lan-refusal.sh
  - src/__tests__/stop-check.test.ts
  - docs/baseline/rust-core-proof-runtime.md
shared_substrate: []
e2e_verification_fixtures:
  - "yarn jest src/__tests__/stop-check.test.ts"
  - "bash scripts/acceptance/stop-check.sh"
  - "bash scripts/acceptance/lan-refusal.sh"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| stop-check-button | button | [idle, loading] | U3 |
| stop-check-result | text | [success, error] | U3 |
| second-simulator-safari | webview | [success, error] | U4 |
| runtime-check-output | terminal | [success, error] | U7 |
| runtime-report | document | [success, error] | U8 |

## Why this slice

Both checks probe the running example app's proxy on an iOS simulator: one from inside the app, one
from outside it. They need the Release build that the first scope's script produces.
