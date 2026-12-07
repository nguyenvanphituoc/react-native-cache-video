---
scope_id: go-no-go-report
topology_type: CHOWDER
use_cases: [UC-09-GoNoGoReport]
covers: [REQ-8, REQ-19]
depends_on: [rust-spike, baseline-timing]
allowed_file_substrate:
  - docs/baseline/rust-go-no-go.md
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures:
  - "test -f docs/baseline/rust-go-no-go.md && grep -qi 'size per processor' docs/baseline/rust-go-no-go.md && grep -qi 'start time' docs/baseline/rust-go-no-go.md && grep -qi 'byte-range' docs/baseline/rust-go-no-go.md && grep -qi '16 KB' docs/baseline/rust-go-no-go.md && grep -qi 'certificate' docs/baseline/rust-go-no-go.md"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

The written verdict for pitch 2 (U10). A document, no code flow (CHOWDER). It depends on the spike's
measurements and the baseline; without spike data the recommendation must read "no decision: spike not run".
