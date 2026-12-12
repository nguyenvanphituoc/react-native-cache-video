---
schema_version: 1
archetype: library
entry_point: src/index.tsx
build_probe: yarn prepare
setup_probe: cargo --version
round_checks:
  - yarn lint
  - yarn typecheck
  - yarn test
  - cargo fmt --check --manifest-path rust/Cargo.toml
  - cargo test --manifest-path rust/Cargo.toml
---

# Project Profile — rust-only-core

`react-native-cache-video` is a React Native library with a TypeScript core (`src/`), native halves
(`ios/`, `android/`) and a Rust core under `rust/`. Consumers reach it through `src/index.tsx`; the host
apps are `example/` and `example-expo/`.

- `launch_probe`: none per round. Release runs of the host apps use the scripts under
  `scripts/acceptance/`, one cell at a time, on the iOS simulator and the Android emulator.
- Virtual devices only: no physical phone is part of this pitch.
- Device runs happen one at a time; parallel Release builds overload the machine.
- Nothing is published, tagged or merged into the main branch by the build.
