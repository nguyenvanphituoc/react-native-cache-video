---
scope_id: bridge-screen
topology_type: LAYER_CAKE
use_cases: [UC-02-StartFromSpikeScreen]
covers: [REQ-10]
depends_on: []
allowed_file_substrate:
  - src/NativeCacheVideoHttpProxy.ts
  - src/__mock__/native-cache-video-http-proxy.js
  - src/index.tsx
  - src/Libs/rustSpike.ts
  - src/__tests__/rust-spike.test.tsx
  - example/src/App.tsx
  - example/src/components/RustSpike.tsx
shared_substrate:
  - example/src/components/RustSpike.tsx
e2e_verification_fixtures:
  - "yarn jest src/__tests__/rust-spike.test.tsx"
  - "yarn typecheck"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| spike-play-button | button | [idle, loading] | U5 |
| spike-readout | text | [idle, loading, success, error] | U6 |
| spike-player | video | [idle, loading, success, error] | U1 |

## Why this slice

The JavaScript path from a button to the native method and back to a player. Both platforms need these
files, so one scope owns them. It is checked with the mock; no native build is part of it.
