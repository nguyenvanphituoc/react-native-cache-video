---
type: pitch
feature: rust-proxy-foundation
lens: standard
appetite: "6 weeks"
status: ready
bounded_context: local-proxy
entities: [ProxyServer, PendingRequest, CacheFileName, BaselineRun, SpikeCore, GoNoGoReport]
tags: [security, proxy, native, rust-spike, baseline]
---

# Safe proxy and proof — spec index

Pitch: `shapeup/rust-proxy-foundation/shaping/shaping.md` and `breadboard.md` (same folder).
Requirements registry: [[../requirements]].

## Digest

- Problem: the video proxy is reachable from other devices on the same network, announces itself there,
  and leaves some requests with no answer. Nobody can yet say whether a shared Rust core is feasible.
- Appetite: ~6 weeks. In: parts A1 to A7. Out: the pitch's No-gos (playlist rewriting in Rust, cache index
  in Rust, per-start secret, MP4 through the proxy, Rust binaries in the npm package, platform player cache,
  a formal security test round).
- Rabbit holes kept in view: RH5 (custom key output is the file name today), RH7 (`BridgeServer` public
  `post`/`put`/`delete`/`patch`), RH8 (an async handler that has not answered yet is not "unhandled").

## Places → screens

| Place | Screen in [[ux-behavior]] | Use cases |
|---|---|---|
| P1 Example app | ExampleApp-Timing | [[usecases/UC-06-RunTimingBaseline]] |
| P2 Native proxy server | (no UI; code affordances N1–N5) | [[usecases/UC-01-StartLocalOnly]], [[usecases/UC-02-NativeRequestIntake]] |
| P3 Library JavaScript | (no UI; N6–N8, N10) | [[usecases/UC-03-DispatchToHandler]], [[usecases/UC-04-SafeCacheFileNames]] |
| P4 Another device | OtherDevice-Request | [[usecases/UC-01-StartLocalOnly]] |
| P5 Spike (side branch) | Spike-RustCore | [[usecases/UC-07-PlayFromRustCore]], [[usecases/UC-08-SpikeMeasurements]] |
| P6 Repository documents | Documents | [[usecases/UC-05-ReleasePatch]], [[usecases/UC-06-RunTimingBaseline]], [[usecases/UC-09-GoNoGoReport]] |

## Document map

- [[domain-model]] — the proxy, the pending request, the cache file name, the spike core.
- [[contracts/native-proxy-server.contract]] — the native module and its HTTP behaviour.
- [[contracts/bridge-server.contract]] — the JavaScript dispatcher between native requests and handlers.
- [[contracts/cache-file-name.contract]] — key derivation and the file name it yields.
- [[ux-behavior]] — the four screens above.
- [[usecases/_index]] — nine use cases.

## Verification limits stated up front

Requirements REQ-0, REQ-9, REQ-6, REQ-16, REQ-17, REQ-7, REQ-18 are observable only with a second device
or real phones (pitch build notes). Unit tests and simulators do not prove them; a run without those
devices reports them as not accepted, never as passed.
