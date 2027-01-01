# Comparison with similar libraries

Checked on 2026-12-22 against npm, GitHub, React Native Directory, each project's README and, for the
claims marked †, its source code. **No other library was built or run.** "Claimed" behaviour of the other
projects is not verified on a device.

Legend: ✅ yes · ⚠️ partial or conditional · ❌ no · — not found in the docs or code read

## Candidates

| Library | Latest release | npm downloads, 30 days to 2026-12-20 | GitHub stars | Engine |
|---|---|---|---|---|
| [`react-native-cache-video`](https://github.com/nguyenvanphituoc/react-native-cache-video) (this repo) | 0.8.1, 2026-12 | 1,420 | 25 | own Rust core |
| [`react-native-video-cache`](https://github.com/zhigang1992/react-native-video-cache) | 2.7.4, 2023-09 | 14,414 | 196 | KTVHTTPCache 2.0 / AndroidVideoCache |
| [`react-native-video-cache-control`](https://github.com/FeatherJiang/react-native-video-cache-control) | 1.2.4, 2025-09 | 3,851 | 20 | KTVHTTPCache 2.0 / AndroidVideoCache |
| [`react-native-video-cache-turbo`](https://github.com/SolankiYogesh/rn-video-cache) | 0.3.1, 2025-09 | 464 | 1 | KTVHTTPCache 3.0 / fork of AndroidVideoCache |
| [`expo-video-cache`](https://github.com/Monisankarnath/expo-video-cache) | 2.1.0, 2026-02 | 2,919 | 11 | own Swift proxy (iOS); no-op on Android |
| [`react-native-hls-cache`](https://github.com/chanphiromsok/react-native-hls-cache) | 1.4.0, 2026-03 | 1,226 | 0 | own Swift proxy (iOS); no-op on Android |
| [`expo-video`](https://docs.expo.dev/versions/latest/sdk/video/) `useCaching` | player built-in | 19,352,280 (whole player) | part of `expo/expo` | the player's own cache |
| [`react-native-video`](https://github.com/TheWidlarzGroup/react-native-video) 6.x cache | player built-in | 2,873,457 (whole player) | 7,777 | SimpleCache / SPTPersistentCache |

React Native Directory's search for "video cache" lists only this library and `react-native-video-cache`,
which it marks unmaintained.

## Features

Column names: **this** = this library, **rnvc** = `react-native-video-cache`, **control** and **turbo** = the
two variants of it, **expo-vc** = `expo-video-cache`, **hls-c** = `react-native-hls-cache`, **expo-video**
and **rn-video** = the player built-ins.

| | this | rnvc | control | turbo | expo-vc | hls-c | expo-video | rn-video 6 |
|---|---|---|---|---|---|---|---|---|
| MP4, iOS | ✅ | ✅ | ✅ | ✅ | ❌ (HLS only) | — | ✅ | ⚠️ opt-in flag |
| MP4, Android | ✅ | ✅ | ✅ | ✅ | ❌ no-op | ❌ no-op | ✅ | ✅ |
| HLS, iOS | ✅ | ⚠️ engine claims it | ⚠️ engine claims it | ⚠️ engine claims it | ✅ | ✅ | ❌ | ❌ |
| HLS, Android | ✅ | ❌ | ❌ | ❌ | ⚠️ player's cache | ⚠️ player's cache | ✅ | ⚠️ player's cache |
| One behaviour on both platforms | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Works with any player | ✅ | ✅ | ✅ | ✅ | ⚠️ iOS only | ⚠️ iOS only | ❌ | ❌ |
| Size limit set from JavaScript | ✅ bytes or count | ❌ about 500 MB † | ❌ † | ❌ † | ✅ bytes | ✅ bytes | ✅ bytes | ⚠️ Android; iOS 100 MB |
| Custom eviction, protected keys | ✅ | ❌ | ❌ | ❌ | ❌ LRU | ❌ LRU | ❌ LRU | ❌ LRU |
| HLS evicted as one video | ✅ | ❌ | ❌ | ❌ | ❌ per file | ❌ per file | — | — |
| Cache hit after a signed URL changes | ✅ `keyRules` | ❌ not exposed | ❌ not exposed | ❌ not exposed | ❌ hashes the URL † | ❌ hashes the URL † | — | ❌ keyed by URL |
| Prefetch | ✅ sliding window | ❌ | ❌ | ❌ | ❌ no API † | ✅ first N segments, cancel | — | — |
| Origin request headers | ✅ rules by host | ❌ | ✅ | ❌ | ❌ | ❌ | ✅ source headers | ✅ source headers |
| Clear all / one video | ✅ / ✅ | ❌ / ❌ | ✅ / ✅ | ❌ / ❌ | ✅ / ❌ | ✅ / ❌ | ✅ / ❌ | ❌ / ❌ |
| Events or cache inspection | ✅ log, `dump`, `status`, `explainKey` | ❌ | ⚠️ progress, `isCached` | ❌ | ❌ | ✅ hit, miss, download, error | ⚠️ cache size | ❌ |

## Platform and setup

| | this | rnvc | control | turbo | expo-vc | hls-c | expo-video | rn-video 6 |
|---|---|---|---|---|---|---|---|---|
| New Architecture | ✅ only (RN 0.76+) | ⚠️ legacy module | ⚠️ legacy module | ✅ TurboModule | ✅ Expo module | ✅ Nitro | ✅ | ⚠️ |
| Expo config plugin | ✅ | ❌ | ❌ | ❌ | — | ✅ | built in | ✅ |
| Runs in Expo Go | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ✅ | ❌ |
| Extra app setup | cleartext and ATS for loopback (plugin does it in Expo) | Maven repository on Android | Maven repository on Android | none claimed | none claimed | `Cache` pod | none | Podfile flag, Gemfile entry |

## The local server

| | this (Rust core) | rnvc, control, turbo | expo-vc, hls-c (iOS) |
|---|---|---|---|
| Listens on | loopback | Android: loopback †. iOS: KTVHTTPCache sets no interface † | no interface restriction set † |
| Authentication | secret per start | none | none |
| Private origins refused | ✅ | ❌ | ❌ |

"No interface restriction" means the code read starts the listener without limiting it to loopback, so
other devices on the same network may be able to reach it. This was **not tested**; test it before stating
it publicly. See [Security](security.md) for this library.

## Where this library is weaker

- Little adoption: fewer downloads and stars than `react-native-video-cache`.
- New Architecture only, and not usable in Expo Go.
- Heavier: about 14 MB to download, because the package carries the built core.
- Never run on real phones or on the oldest supported systems.
- The first seek on a large uncached `.mp4` waits for the whole download and can hold about twice the file
  in memory.
- Prefetch of a master playlist follows only its first variant.
- Only HLS, `.mp4` and `.m4v` addresses are accepted.
- Refuses private and loopback origins, which blocks a media server on a local network.

Details: [Performance and what is not measured](performance.md) and [Known issues](known-issues.md).

## Which to pick

| Need | Choice |
|---|---|
| Expo app, MP4 only (or HLS on Android only) | `expo-video` `useCaching`; no extra library |
| HLS cached on both platforms with one policy, or signed URLs | this library |
| Simple MP4 caching on an old-architecture app | `react-native-video-cache`, knowing it is unmaintained |

## Sources

- npm registry and download API; GitHub API; [React Native Directory](https://reactnative.directory/)
- READMEs and source of the six libraries linked above
- Engines: [KTVHTTPCache](https://github.com/ChangbaDevs/KTVHTTPCache),
  [AndroidVideoCache](https://github.com/danikula/AndroidVideoCache) (no HLS; last push 2023-03)
- [`expo-video` caching](https://docs.expo.dev/versions/latest/sdk/video/#caching-videos)
- [`react-native-video` 6.x caching](https://github.com/TheWidlarzGroup/react-native-video/blob/master/docs/versioned_docs/version-6.x/other/caching.md)
  (version 7, still a pre-release, changes it to `shouldCache`, progressive files only)
