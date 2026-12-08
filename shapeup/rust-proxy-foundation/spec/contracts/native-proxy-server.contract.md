---
type: contract
feature: rust-proxy-foundation
repository: NativeProxyServer
source: be-service
platforms: [android, ios]
depends_on: ["[[../domain-model]]"]
status: ready
---

# Contract — NativeProxyServer

TurboModule `CacheVideoHttpProxy` (`src/NativeCacheVideoHttpProxy.ts`). The method signatures do not change.
One written contract for both platforms (stack profile LIBRARY-04); where they differ the row says so.

## Request

| Method | Arguments | Rule |
|---|---|---|
| `start` | `port: number`, `serviceName: string` | binds `127.0.0.1:port` only; `serviceName` accepted and ignored (no Bonjour on iOS, never used on Android) |
| `respond` | `requestId`, `code`, `type`, `body`, `headersJson?` | releases the waiter of `requestId`; unknown or already-answered id is a no-op, never a crash |
| `stop` | — | answers every waiting request, then stops listening |

## HTTP intake (what the player or another client sees)

| Request | Android | iOS |
|---|---|---|
| `GET` | forwarded to JavaScript; waits for `respond` | forwarded to JavaScript (unchanged) |
| `HEAD` | forwarded to JavaScript as `GET`; body not sent | GCDWebServer behaviour for an unregistered method, unchanged |
| `POST`, `PUT`, `DELETE` | 405 at once, never forwarded | forwarded to JavaScript (unchanged; `BridgeServer` decides) |
| any other method | 405 at once | GCDWebServer behaviour, unchanged |
| from another device | connection refused (not listening on that interface) | connection refused (`BindToLocalhost`) |

## Response

| Case | Status | Body |
|---|---|---|
| JavaScript answered | the `code` given to `respond` | the body given to `respond` |
| method refused natively (Android) | 405 | short plain text |
| server stopped while waiting | 503 | short plain text |

`code` is any three-digit HTTP status, on both platforms, including ones the native server library has no
name for (502 and 504 on Android). JavaScript sends its own statuses and passes the origin's through. A number
that is not three digits is a caller error and never a crash: Android answers 500 `RESPOND_FAILED`; iOS writes a
status line that the client rejects.

## Error Cases

| Code | Condition | Status | Handling |
|---|---|---|---|
| `METHOD_NOT_ALLOWED` | Android receives a method other than `GET`/`HEAD` | 405 | answered at once, nothing forwarded |
| `SERVER_STOPPED` | `stop()` while a request waits | 503 | every waiter answered before `stop` returns |
| `PORT_BIND_FAILED` | bind fails (existing) | — | `start` rejects (unchanged) |

## Concurrency
Each waiting request has its own waiter. No thread sleeps in a loop to wait (REQ-11). Simultaneous requests
each receive their own answer (REQ-2).
