---
type: usecase
feature: rust-proxy-foundation
id: UC-03-DispatchToHandler
bounded_context: local-proxy
actor: System
entities: [PendingRequest]
repositories: [BridgeServer]
domain_events_emitted: []
tags: [A2, javascript]
depends_on: ["[[../domain-model]]", "[[../contracts/bridge-server.contract]]"]
status: ready
---

# Use Case: Dispatch a forwarded request to a handler

## Summary
The JavaScript dispatcher sends each forwarded request to its matching handlers and refuses at once a request
no handler matches. Breadboard: N6. Requirements: REQ-3, REQ-12, REQ-22.

## Preconditions
- `BridgeServer` started; handlers registered through `get`/`post`/`put`/`delete`/`patch`/`use`.

## Input
```typescript
interface ForwardedRequest { requestId: string; type: string; url: string; headers?: Record<string, string>; postData?: unknown }
```

## Steps
```
1. Build the request; select handlers whose method and url match (or '*').
2. Zero handlers → respond 405 at once; stop.
3. Otherwise run handlers in order as today (async handlers may answer later).
```

## Output
One native `respond` call per request.

## System Flow
```
[N3 native intake] → JS event → [N6 dispatcher] → handler (N8) → respond → [N4]
                                        └→ no match → respond 405
```

## Invariants
- [INV-01] A request that matches no handler is answered 405 at once.
- [INV-02] A request that matches a handler is never refused by the dispatcher, even when the handler answers later.
- [INV-03] The public methods `get`, `post`, `put`, `delete`, `patch`, `use` keep working on both platforms.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `NO_HANDLER` | no handler matches | 405 | respond at once |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | jest: forward a POST with only a GET handler registered | native `respond` called once with 405 | D1: INV-01 |
| TS-INV-02 | test | jest: GET handler that resolves after a delay | no 405; the handler's answer is sent once | D1: INV-02 |
| TS-INV-03 | test | jest: register a `post` handler, forward a POST | the handler runs and answers | D1: INV-03 |
| TS-ERR-NO_HANDLER | test | jest: unregistered url | 405 | D2 |
