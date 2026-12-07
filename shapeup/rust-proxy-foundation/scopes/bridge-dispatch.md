---
scope_id: bridge-dispatch
topology_type: LAYER_CAKE
use_cases: [UC-03-DispatchToHandler]
covers: [REQ-3, REQ-12, REQ-22]
depends_on: [safe-file-names]
allowed_file_substrate:
  - src/Libs/httpProxy.ts
  - src/__tests__/bridge-dispatch-refusal.test.ts
  - src/__tests__/http-proxy.test.ts
  - src/__tests__/proxy-refusals-integration.test.ts
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures:
  - "test -f src/__tests__/bridge-dispatch-refusal.test.ts && test -f src/__tests__/proxy-refusals-integration.test.ts && yarn jest src/__tests__/bridge-dispatch-refusal.test.ts src/__tests__/http-proxy.test.ts src/__tests__/proxy-refusals-integration.test.ts"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

The dispatcher is the step between a forwarded native request and the handler that answers it: a request
no handler matches must be refused at once, while public `post`/`put`/`delete`/`patch` handlers keep
working (pitch RH7, RH8). Its integration test also forwards a GET whose key cannot be derived, so it
builds after `safe-file-names`.
