---
type: contract
feature: rust-proxy-foundation
repository: BridgeServer
source: be-service
depends_on: ["[[../domain-model]]", "[[native-proxy-server.contract]]"]
status: ready
---

# Contract — BridgeServer dispatcher

`src/Libs/httpProxy.ts`, the callback `startNative` passes to native `start`. Public methods `get`, `post`,
`put`, `delete`, `patch`, `use` keep their signatures (pitch RH7).

## Request
A forwarded native request: `{ requestId, type (method), url, headers, postData? }` (unchanged shape).

## Dispatch rule

| Matching handlers (method equal or `*`, url equal or `*`) | Result |
|---|---|
| zero | respond `405` with a short plain-text body at once |
| one or more | each runs in order as today; a handler that answers later (async) is not refused (pitch RH8) |

## Response
Through `Response.send` / `Response.json` (unchanged), which calls native `respond`.

## Error Cases

| Code | Condition | Status | Handling |
|---|---|---|---|
| `NO_HANDLER` | no registered handler matches method and url | 405 | answered at once |
