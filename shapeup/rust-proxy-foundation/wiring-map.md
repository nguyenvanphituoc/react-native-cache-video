---
schema_version: 1
feature: rust-proxy-foundation
entry_point: src/index.tsx
---

# Wiring map — rust-proxy-foundation

Composition root: `src/index.tsx` (project profile). Native engines attach through the TurboModule
`CacheVideoHttpProxy`, which `src/Libs/httpProxy.ts` (`BridgeServer`) calls and which `CacheManager`
(exported from `src/index.tsx`) owns. Host apps reach everything through the package root.

## Wiring

| use_case | engine | wiring_seam | entry_call_site | affordance |
|---|---|---|---|---|
| UC-01 | android/src/main/java/com/cachevideo/httpServer/Server.kt | constructed by the TurboModule's `start`, bound to 127.0.0.1 | src/index.tsx — CacheManager start → BridgeServer.listen → native start | U1 player plays, U2 ready (P1); U5 refused (P4) |
| UC-01 | ios/CacheVideoHttpProxy.mm | TurboModule `start` builds GCDWebServer options with BindToLocalhost, no Bonjour name | src/index.tsx — CacheManager start → BridgeServer.listen → native start | U1 player plays, U2 ready (P1); U5 refused (P4) |
| UC-02 | android/src/main/java/com/cachevideo/httpServer/Server.kt | NanoHTTPD `serve` per request; `respond` and `stop` TurboModule methods release waiters | src/index.tsx — CacheManager request handling and stop → native respond / stop | U1 player gets every answer (P1) |
| UC-02 | ios/CacheVideoHttpProxy.mm | GCDWebServer handlers store completion blocks; TurboModule `stop` answers them | src/index.tsx — CacheManager stop → native stop | U1 player gets every answer (P1) |
| UC-03 | src/Libs/httpProxy.ts | the `startNative` callback registered with native `start` dispatches each forwarded request | src/index.tsx — CacheManager start → BridgeServer.listen | U1 player gets 405 instead of a hang (P1) |
| UC-04 | src/Utils/cacheKeyPolicy.ts | `normalizeCacheKey` / `filePathFor` called by the manager's request handler and API calls | src/index.tsx — CacheManager (ProxyCacheManager.addRequestHandlers registers the GET handler) | U1 player plays cached video (P1) |
| UC-04 | src/ProxyCacheManager.ts | `addRequestHandlers` registers the built-in GET handler on BridgeServer at start | src/index.tsx — CacheManager export | U1 player gets 400 for a key that cannot be derived (P1) |
| UC-05 | package.json | version field read by npm at publish | not code: the package manifest itself | U6 release notes (P6) |
| UC-06 | example/src/timing/timingCheck.ts | imported by an example app screen component next to ReadinessIndicator; uses the package root import | example app → src/index.tsx (package root) | U3 Run timing → U4 readout (P1); U7 report (P6) |
| UC-07 | spike/rust-core/src/lib.rs | started by a branch-only TurboModule method through JNI / C bridge | src/index.tsx — side branch only, never on the release branch | U8 Play from Rust core → U1 (P5) |
| UC-08 | spike/rust-core/src/lib.rs | the same start reports time; one HTTPS check function | src/index.tsx — side branch only | U9 readout (P5) |
| UC-09 | docs/baseline/rust-go-no-go.md | not code: a document | not code | U10 go/no-go report (P6) |

## Deviations

- UC-05 and UC-09 have no code engine: their deliverables are a manifest field and a document. Their
  "engine" cell names the file that carries the deliverable.
- UC-07 and UC-08 engines are intended paths on a side branch that is never published (pitch A6). They do not
  exist and must not be created in the release checkout, so the reachability oracle will find no file for them
  here. This is the gap to raise: the spike's attachment exists only on the side branch.
- UC-06's timing check attaches to the example app, a first-party consumer of the package root, not to the
  library itself.
