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

# Project Profile — rust-playback

`react-native-cache-video` is a React Native library with a TypeScript core (`src/`), native halves
(`ios/`, `android/`) and, in this pitch, a Rust core under `rust/`. The composition root consumers reach
is `src/index.tsx`; native work is also reachable through `src/NativeCacheVideoHttpProxy.ts` and the
host apps `example/` and `example-expo/`.

- `launch_probe`: none per round. Release runs of the host apps use
  `scripts/acceptance/release-cells.sh`, one cell at a time, on the iOS simulator and Android emulator.
- No physical phone: no performance figure is recorded.
