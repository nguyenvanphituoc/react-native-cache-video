---
schema_version: 1
archetype: library
entry_point: src/index.tsx
build_probe: yarn prepare
---

# Project Profile — rust-proxy-foundation

`react-native-cache-video` is a React Native library (TurboModule-backed HLS/MP4 caching proxy with
native servers in `ios/` and `android/`). The composition root consumers reach is the package's public
export surface, `src/index.tsx`; a use case is wired in when it is reachable from that entry point, from
the native module specification (`src/NativeCacheVideoHttpProxy.ts`), or from the host apps `example/`
and `example-expo/` acting as first-party consumers.

- `build_probe`: `yarn prepare` builds the library, its types and the Expo config plugin.
- `launch_probe`: none. Installing and launching the host apps on a simulator, emulator or phone is not
  automated in this repository (stack profile, section 8: device verification is *to build*). The pitch's
  baseline and Rust spike need a real iPhone and a mid-range Android phone; nothing in an unattended run
  owns that risk.
