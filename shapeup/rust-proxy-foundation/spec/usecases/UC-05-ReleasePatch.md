---
type: usecase
feature: rust-proxy-foundation
id: UC-05-ReleasePatch
bounded_context: local-proxy
actor: Maintainer
entities: []
repositories: []
domain_events_emitted: []
tags: [A4, release]
depends_on: ["[[UC-01-StartLocalOnly]]", "[[UC-02-NativeRequestIntake]]", "[[UC-03-DispatchToHandler]]", "[[UC-04-SafeCacheFileNames]]"]
status: ready
---

# Use Case: Prepare the patch release

## Summary
The maintainer prepares the fixes of A1–A3 as a patch version of their own, ahead of any Rust work, with release
notes. Publishing to npm is the maintainer's act, outside the run. Breadboard: U6. Requirements: REQ-5, REQ-14, REQ-15.

## Preconditions
- UC-01 to UC-04 are built.

## Steps
```
1. Bump the package version to the next patch (0.5.2).
2. Write release notes (U6): what changed, no code change needed, unsafe custom keys download again once.
3. The package contents hold no Rust code, no spike code, no tests and no mocks.
4. Lint, typecheck, test and the library build pass.
```

## Output
A version number, release notes, and a package that builds.

## System Flow
```
[maintainer] → package.json version → release notes (U6) → yarn prepare → npm pack --dry-run
```

## Invariants
- [INV-01] The public API of 0.5.1 (exports, native method signatures, event names) is unchanged, so an app upgrades with no code change.
- [INV-02] The patch contains none of the Rust spike.

## Error Cases
_None: a failing build or check blocks the release; there is no user-facing error._

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | `yarn typecheck` and `yarn test` with the existing public-API tests | green | D1: INV-01 |
| TS-INV-02 | process | `npm pack --dry-run` | lists no `.rs` file, no Rust folder, no spike module | D1: INV-02, D4: no Rust binaries in the npm package |
