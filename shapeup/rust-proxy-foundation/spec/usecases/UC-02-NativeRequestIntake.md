---
type: usecase
feature: rust-proxy-foundation
id: UC-02-NativeRequestIntake
bounded_context: local-proxy
actor: System
entities: [ProxyServer, PendingRequest]
repositories: [NativeProxyServer]
domain_events_emitted: []
tags: [A2]
depends_on: ["[[../domain-model]]", "[[../contracts/native-proxy-server.contract]]"]
status: ready
---

# Use Case: Native intake answers every request

## Summary
The native server takes each player request, forwards the ones JavaScript serves, refuses the rest at once,
and guarantees every waiting request an answer, including on stop. Breadboard: N3, N4, N5, S1.
Requirements: REQ-2, REQ-10, REQ-11, REQ-3, REQ-12, REQ-21, REQ-23.

## Preconditions
- The proxy is started ([[UC-01-StartLocalOnly]]).

## Input
```typescript
interface IncomingRequest { method: string; uri: string; headers: Record<string, string> }
```

## Steps
```
1. Android serve(): method GET → forward; HEAD → forward as GET, send no body; other → 405 at once.
2. A forwarded request gets its own waiter (S1), keyed by requestId; the JS event is emitted.
3. respond(requestId, …) completes that waiter only; unknown id is a no-op.
4. The request thread waits on its waiter without polling (no sleep loop).
5. iOS: registered handlers unchanged; each stores its completion block by requestId.
6. stop(): every waiter (Android) / completion block (iOS) is answered with 503, then the server stops.
```

## Output
An HTTP response per request (see the contract's Response table).

## System Flow
```
[U1 player] → [N3 intake] → S1 waiter → JS event → [UC-03 dispatcher] → respond → [N4] → U1
[host stop()] → [N5] → every S1 waiter answered 503
```

## Invariants
- [INV-01] Every request that reaches intake receives exactly one answer.
- [INV-02] Simultaneous requests each receive their own answer, never another request's.
- [INV-03] No thread waits by sleeping in a loop.
- [INV-04] After `stop()` returns, no request is still waiting.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `METHOD_NOT_ALLOWED` | Android: method other than GET/HEAD | 405 | answered at once, not forwarded |
| `SERVER_STOPPED` | stop while a request waits | 503 | answered before stop returns |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | Android JVM test: forward a request, call respond | the client receives the given status and body | D1: INV-01 |
| TS-INV-02 | process | Android JVM test: N simultaneous requests answered in reverse order | each client gets its own body | D1: INV-02 |
| TS-INV-03 | process | Android JVM test / source: wait path | waiting uses a blocking waiter; no `Thread.sleep` loop remains in `Server.kt` | D1: INV-03 |
| TS-INV-04 | process | Android JVM test: stop with waiting requests | each waiting client receives 503 promptly | D1: INV-04 |
| TS-ERR-METHOD_NOT_ALLOWED | process | Android JVM test: POST, PUT, DELETE, PATCH | 405 at once, no forward | D2 |
| TS-ERR-SERVER_STOPPED | process | iOS: library compiles with stop calling every stored block | builds; manual simulator check records 503 on stop | D2 |
| TS-REQ-method-HEAD | process | Android JVM test: HEAD request | forwarded as GET; headers returned, no body | D3 |

## Integration Points
- → [[UC-03-DispatchToHandler]] — forwarded requests
