---
schema_version: 1
archetype: library
entry_point: src/index.tsx
build_probe: yarn prepare
---

# Project Profile — rust-core-spike

`react-native-cache-video` is a React Native library with native servers in `ios/` and `android/`. The
composition root consumers reach is `src/index.tsx`; a use case is wired in when it is reachable from
that entry point, the native module specification, or the host app `example/`.

- `build_probe`: `yarn prepare` builds the library, its types and the Expo config plugin.
- `launch_probe`: none is automated. The pitch's own work launches `example/` on an iOS simulator
  (one is booted on this machine) and an Android emulator (AVD `Pixel_6_Pro` exists; a 16 KB page
  system image, `android-36.1/google_apis_ps16k`, is installed).
- Rust: installed with rustup on this machine with the maintainer's agreement, in `~/.cargo/bin`, which
  is not on `PATH` by default. Android NDK versions are under `~/Library/Android/sdk/ndk/`.
- Branch: the spike is on `feat/rust-core-spike`, cut from the head of the `rust-core-proof` pull
  request at the maintainer's request. The branch is never merged.
