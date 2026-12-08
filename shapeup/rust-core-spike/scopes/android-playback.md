---
scope_id: android-playback
topology_type: LAYER_CAKE
use_cases: [UC-04-PlayOnAndroid]
covers: [REQ-9, REQ-10, REQ-11, REQ-12]
depends_on: [rust-core, bridge-screen]
allowed_file_substrate:
  - android/build.gradle
  - android/consumer-rules.pro
  - android/proguard-rules.pro
  - android/src/main/AndroidManifest.xml
  - android/src/main/java/com/cachevideo/**
  - example/android/build.gradle
  - example/android/settings.gradle
  - example/android/app/build.gradle
  - example/android/app/proguard-rules.pro
  - scripts/rust/play-android.sh
  - rust/src/android.rs
  - rust/Cargo.toml
  - rust/Cargo.lock
  - example/src/components/RustSpike.tsx
  - tsconfig.json
  - tsconfig.build.json
shared_substrate:
  - tsconfig.json
  - tsconfig.build.json
  - rust/src/android.rs
  - rust/Cargo.toml
  - rust/Cargo.lock
  - example/src/components/RustSpike.tsx
e2e_verification_fixtures:
  - "bash scripts/rust/play-android.sh"
affordance_manifest: []
hill_phase: UPHILL_UNKNOWN
superseded_by: null
---

## Why this slice

One flow from the library's Android module to a playing and seeking video in a Release app on an
emulator with 16 KB pages. A first full build is done by hand before the fixture runs.

Amended during the build: both `tsconfig` files were added so the copied `.ts` media segments in build
folders are excluded from type checking. Exclusion entries only.
