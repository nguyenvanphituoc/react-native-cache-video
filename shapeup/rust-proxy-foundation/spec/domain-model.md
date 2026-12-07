---
type: domain-model
feature: rust-proxy-foundation
lens: standard
bounded_context: local-proxy
entities: [ProxyServer, PendingRequest, CacheFileName, BaselineRun, SpikeCore, GoNoGoReport]
repositories: [NativeProxyServer, BridgeServer, CacheFileNamePolicy]
depends_on: ["[[_index]]"]
status: ready
---

# Domain model — local proxy

One bounded context, `local-proxy`: the loopback HTTP proxy a host app plays video through. No database;
the stores are the native server's in-memory waiters (S1) and the cache folder on disk (S2).

## Aggregates

### ProxyServer (extended)
Native server, one per JavaScript runtime. Android: `Server.kt` (NanoHTTPD) created by
`CacheVideoHttpProxyModule.kt`. iOS: GCDWebServer in `CacheVideoHttpProxy.mm`.
- Value objects: `Port` (integer 49152–65535, unchanged), `BindAddress` — always `127.0.0.1` (new; breadboard N1, N2),
  `ServiceName` — still accepted by `start(port, serviceName)` and ignored (REQ-20).
- Owns `PendingRequest` entities (S1).
- Invariants: listens on loopback only; never advertises itself on the network (no Bonjour); `stop()` leaves
  no `PendingRequest` unanswered.

### PendingRequest (extended)
One request from the player waiting for the JavaScript answer.
- Identity: `requestId` (string, unchanged).
- State: `waiting` → `answered` (by `respond(requestId, …)`) or `answered-on-stop` (by `stop()`).
- Android: one waiter per request (a latch or future in a concurrent map) replaces the shared `HashMap`
  polled with `Thread.sleep` (busy waiting, REQ-11). iOS: one stored completion block per request.
- Methods: native intake decides per method — Android forwards `GET` and `HEAD` (as `GET`), refuses others
  with 405 at once (REQ-21); iOS forwards the methods it registers to JavaScript (REQ-22).

### BridgeServer dispatcher (extended, `src/Libs/httpProxy.ts`)
Matches a forwarded request to the registered handlers by method and URL. Public API (`get`, `post`, `put`,
`delete`, `patch`, `use`) is unchanged (pitch RH7).
- New rule: zero matching handlers → 405 at once. One or more matching handlers → they run as today, even when
  they answer later (pitch RH8).

### CacheFileName (value object, `src/Utils/cacheKeyPolicy.ts`)
The file name a cached resource is written under, derived by `normalizeCacheKey`.
- Default derivation (hash of host + path + kept query, plus extension): unchanged.
- Custom `urlKeyExtractor` output: kept as-is when it is a safe name; hashed when it is not (REQ-25).
  A safe name contains no path separator (`/`, `\`), is not `.` or `..`, has no `..` segment, no NUL or control
  character, and is not empty.
- Fail-safe (empty URL, malformed URL, extractor throws): the file name is never the raw address (REQ-4);
  `usedFailSafe: true` lets a request handler refuse with 400 (REQ-24).
- Registry key (`keyFor`) is unchanged (pitch RH5), so caches written by 0.5.1 under default or safe names are found again (REQ-14).
- Invariant: `filePathFor(url, folder, prefix)` always resolves inside `folder` (REQ-13).

### BaselineRun (new, example app + document)
A timing check in the example app (breadboard N9): requests one proxied address, records time to first byte
and whether the cache served it (from the existing `RNCV_CACHE_STATUS` event, N10). The written procedure and
the numbers live in a committed document (U7). Numbers come only from runs on real phones.

### SpikeCore (new, side branch only)
A Rust loopback server on the phone serving a prepared sample folder (S3: HLS with relative addresses, one
MP4) with byte ranges, started from the library's TurboModule through hand-written JNI (Android) and C (iOS)
bridge code; one HTTPS request through the platform certificate verifier. Never published (REQ-27).

### GoNoGoReport (new, document)
Written verdict for pitch 2 covering size per processor type, start time, byte-range answers, 16 KB pages and
certificate checking (REQ-19).

## Domain events
- `RNCV_CACHE_STATUS` (existing) — hit/miss per request; read by the timing check.

## Repository interfaces (contracts)
- `NativeProxyServer` → [[contracts/native-proxy-server.contract]]
- `BridgeServer` → [[contracts/bridge-server.contract]]
- `CacheFileNamePolicy` → [[contracts/cache-file-name.contract]]

## Units
Sizes in bytes, durations in milliseconds (stack profile DOM-09).
