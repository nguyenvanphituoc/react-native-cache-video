---
scope_id: rust-spike
topology_type: ICEBERG
use_cases: [UC-07-PlayFromRustCore, UC-08-SpikeMeasurements]
covers: [REQ-7, REQ-18, REQ-27, REQ-19]
depends_on: []
allowed_file_substrate: []
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures: [TBD]
fixtures_tbd_reason: "needs a Rust toolchain (absent), a real iPhone and a mid-range Android phone (absent), and a side branch that is never published; no command can exit 0 in this checkout"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| play-from-rust-button | button | [idle, loading, success, error] | U8 |
| rust-spike-readout | text | [idle, loading, success, error] | U9 |

## Why this slice

The spike is one flow: a branch-only TurboModule method starts a Rust core through hand-written bridge
code, the player plays the sample, and the same start reports its time and one certificate check. It must
live on a side branch that is never published (REQ-27); this checkout publishes `android/`, `ios/` and `src/`,
so the substrate here is deliberately empty and the fixtures are TBD. Flagged for the Board Review: build
elsewhere by a person, or route to the Cut-List Review.
