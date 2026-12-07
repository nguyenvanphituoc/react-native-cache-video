---
scope_id: patch-release
topology_type: CHOWDER
use_cases: [UC-05-ReleasePatch]
covers: [REQ-5, REQ-14, REQ-15]
depends_on: [native-proxy, bridge-dispatch, safe-file-names]
allowed_file_substrate:
  - package.json
  - CHANGELOG.md
  - README.md
shared_substrate: []
affordance_manifest: []
e2e_verification_fixtures:
  - "yarn lint && yarn typecheck && yarn test && yarn prepare"
  - "node -e \"const p=require('./package.json');if(p.version!=='0.5.2')process.exit(1)\""
  - "grep -q '0.5.2' CHANGELOG.md && grep -qi 'download' CHANGELOG.md"
  - "! npm pack --dry-run 2>&1 | grep -E '\\.rs$|spike/|android/src/test/'"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

The release is its own deliverable (pitch A4, REQ-15): a version, notes, and a package that holds the
fixes and nothing of the spike or the new native tests. It cannot start until the three fix scopes are green.
CHOWDER: manifest and documents, no code flow.
