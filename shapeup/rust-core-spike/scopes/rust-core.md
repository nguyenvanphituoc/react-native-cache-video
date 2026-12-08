---
scope_id: rust-core
topology_type: ICEBERG
use_cases: [UC-01-ServeSampleRanges]
covers: [REQ-4, REQ-12]
depends_on: []
allowed_file_substrate:
  - rust/**
  - scripts/rust/test.sh
  - scripts/rust/build.sh
  - scripts/rust/sample.sh
  - scripts/rust/env.sh
  - .gitignore
shared_substrate:
  - rust/src/android.rs
  - rust/src/ios.rs
  - rust/Cargo.toml
  - rust/Cargo.lock
e2e_verification_fixtures:
  - "bash scripts/rust/test.sh"
  - "bash scripts/rust/build.sh android"
  - "bash scripts/rust/build.sh ios"
  - "bash scripts/rust/sample.sh"
affordance_manifest: []
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

One flow: a request comes in, the core answers it, and the same core is built into the form each
platform links. Its tests run on the maintainer's machine, before any app is involved.
