---
scope_id: safe-file-names
topology_type: LAYER_CAKE
use_cases: [UC-04-SafeCacheFileNames]
covers: [REQ-4, REQ-13, REQ-14, REQ-24, REQ-25]
depends_on: []
allowed_file_substrate:
  - src/Utils/cacheKeyPolicy.ts
  - src/ProxyCacheManager.ts
  - src/__tests__/safe-file-names.test.ts
  - src/__tests__/cache-key-policy.test.ts
  - src/__tests__/serve-guard.test.ts
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures:
  - "test -f src/__tests__/safe-file-names.test.ts && yarn jest src/__tests__/safe-file-names.test.ts src/__tests__/cache-key-policy.test.ts src/__tests__/serve-guard.test.ts"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

One call chain: the manager's built-in GET handler (application) asks the key policy (core) for a file
name, then writes into the cache folder. The policy change (never a raw address, unsafe custom names
hashed, default and safe names unchanged) and the handler's 400 on a key that cannot be derived ship together.
