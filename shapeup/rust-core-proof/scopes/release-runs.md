---
scope_id: release-runs
topology_type: CHOWDER
use_cases: [UC-01-RunReleaseBuilds]
covers: [REQ-0, REQ-7]
depends_on: []
allowed_file_substrate:
  - example/android/app/src/main/AndroidManifest.xml
  - example/android/app/src/main/res/xml/**
  - example/android/app/src/debug/**
  - example/ios/Podfile
  - example/ios/Podfile.lock
  - example/ios/CacheVideoExample.xcodeproj/**
  - example-expo/src/**
  - example-expo/app.json
  - example-expo/package.json
  - example-expo/plugins/**
  - scripts/acceptance/lib.sh
  - scripts/acceptance/release-cells.sh
  - src/__tests__/release-cleartext.test.ts
  - docs/baseline/rust-core-proof-release.md
  - .gitignore
shared_substrate: []
e2e_verification_fixtures:
  - "yarn jest src/__tests__/release-cleartext.test.ts"
  - "bash scripts/acceptance/release-cells.sh cli-ios"
  - "bash scripts/acceptance/release-cells.sh expo-ios"
  - "yarn typecheck"
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Affordances

| test_id | role | required_states | source |
|---|---|---|---|
| video-player | video | [idle, success] | U1 |
| readiness-indicator | text | [loading, success, error] | U2 |
| release-check-output | terminal | [success, error] | U7 |
| release-report | document | [success, error] | U8 |

## Why this slice

One flow: build a host app in Release, run it, record what was seen. It crosses the app configuration,
a script and a report. Each fixture is one cell, because a single command is stopped after ten minutes.
Builds are incremental, so a first full build is done by hand before the fixtures are run.

Amended during the build, on the maintainer's instruction of 2026-12-08: this machine verifies on the
iOS simulator only, and Android is tested by the maintainer on another machine. The two Android cell
fixtures passed once in this build before they were removed here. A type check was added.
