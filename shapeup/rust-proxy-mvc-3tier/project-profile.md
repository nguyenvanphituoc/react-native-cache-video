---
schema_version: 1
archetype: library
entry_point: src/index.tsx
build_probe: yarn prepare
setup_probe: '"$HOME/.cargo/bin/cargo" --version'
round_checks:
  - yarn lint
  - yarn typecheck
  - yarn test
  - PATH="$HOME/.cargo/bin:$PATH" cargo fmt --check --manifest-path rust/Cargo.toml
  - PATH="$HOME/.cargo/bin:$PATH" cargo test --manifest-path rust/Cargo.toml
---

# Project Profile — rust-proxy-mvc-3tier

`react-native-cache-video` is a React Native library: TypeScript in `src/`, native halves in `ios/` and
`android/`, a Rust core in `rust/` and an Expo config plugin in `plugin/`. Consumers reach it through
`src/index.tsx`; the host apps are `example/` and `example-expo/`.

- Rust is installed under `~/.cargo/bin`, which is not on the default shell path. CocoaPods and the
  XCFramework build need `LANG=en_US.UTF-8`.
- `launch_probe`: none per round. Release runs of the host apps use the scripts under
  `scripts/acceptance/` (`release-cells.sh`, `local/android.sh`), one cell at a time.
- Device runs happen one at a time; parallel Release builds overload the machine.
- No Android phone, iOS 15.1 runtime or API 24 image exists here.
- Nothing is published, tagged or merged into the default branch by the build.
