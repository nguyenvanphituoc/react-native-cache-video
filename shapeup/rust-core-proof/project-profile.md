---
schema_version: 1
archetype: library
entry_point: src/index.tsx
build_probe: yarn prepare
---

# Project Profile — rust-core-proof

`react-native-cache-video` is a React Native library with native servers in `ios/` and `android/`. The
composition root consumers reach is `src/index.tsx`; a use case is wired in when it is reachable from
that entry point, the native module specification, or the host apps `example/` and `example-expo/`.

- `build_probe`: `yarn prepare` builds the library, its types and the Expo config plugin.
- `launch_probe`: none is automated. The pitch's own work launches the host apps on an iOS simulator
  (one is booted on this machine) and an Android emulator (AVD `Pixel_6_Pro` exists).
