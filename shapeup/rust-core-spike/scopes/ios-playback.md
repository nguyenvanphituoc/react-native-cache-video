---
scope_id: ios-playback
topology_type: LAYER_CAKE
use_cases: [UC-03-PlayOnIos]
covers: [REQ-2, REQ-10, REQ-12]
depends_on: [rust-core, bridge-screen]
allowed_file_substrate:
  - ios/CacheVideoHttpProxy.h
  - ios/CacheVideoHttpProxy.mm
  - ios/rust/**
  - react-native-cache-video.podspec
  - example/ios/Podfile
  - example/ios/Podfile.lock
  - example/ios/CacheVideoExample.xcodeproj/**
  - scripts/rust/play-ios.sh
  - rust/src/ios.rs
  - rust/Cargo.toml
  - rust/Cargo.lock
  - example/src/components/RustSpike.tsx
  - tsconfig.json
  - tsconfig.build.json
shared_substrate:
  - tsconfig.json
  - tsconfig.build.json
  - rust/src/ios.rs
  - rust/Cargo.toml
  - rust/Cargo.lock
  - example/src/components/RustSpike.tsx
e2e_verification_fixtures:
  - "bash scripts/rust/play-ios.sh"
affordance_manifest: []
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

One flow from the library's iOS module to a playing and seeking video in a Release app on the
simulator. A first full build is done by hand before the fixture runs.

Amended during the build: both `tsconfig` files were added so the copied `.ts` media segments in build
folders are excluded from type checking. Exclusion entries only.
