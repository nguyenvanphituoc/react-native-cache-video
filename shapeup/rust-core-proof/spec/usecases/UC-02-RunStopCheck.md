---
type: usecase
feature: rust-core-proof
id: UC-02-RunStopCheck
actor: Admin
depends_on: ["[[domain-model]]", "[[ux-behavior]]"]
status: draft
---

# Use Case: RunStopCheck

## Summary
The maintainer starts the stop check in the example app and sees the waiting request answered with 503.

## Preconditions
- `example/` Release is installed on an iOS simulator and the server is `ready`.

## Input

```typescript
interface RunStopCheckInput {
  trigger: 'button' | 'launch-argument';
}
```

## Steps

```
1. Send the proxy a request whose origin never answers, so it stays waiting
2. Confirm it is still waiting, then stop the server
3. Record the status the waiting request received
4. Start the server again and wait until it is ready
5. Show the outcome on screen and store it for the script
```

## Output

```typescript
interface RunStopCheckOutput {
  status: number | 'no answer';
  serverReadyAgain: boolean;
}
```

## System Flow

```
[UI: HostApps → "Run stop check"]
  → [example stop check helper: request, disable server, enable server]
    → [library: BridgeServer stop / start]
      → [native stop(): answers waiting requests with 503]
```

## Invariants
- [INV-01] The check ends with the server running again, whether it passes or fails.
- [INV-02] A request that was answered before the stop does not count as a pass.

## Error Cases

| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `ANSWERED_EARLY` | the request is answered before stop is called | — | result reads failed, naming the status |
| `NOT_503` | after stop the request gets another status or none within 10 seconds | — | result reads failed, naming what was seen |
| `NOT_RESTARTED` | the server is not ready again within 10 seconds | — | result reads failed |

## Test Surface

| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | test | make stop or the request throw in the helper's test | the server is started again | D1: INV-01 |
| TS-INV-02 | test | give the helper a request that resolves 503 before stop | failed, `ANSWERED_EARLY` | D1: INV-02 |
| TS-ERR-ANSWERED_EARLY | test | request resolves before stop | failed result naming the status | D2 |
| TS-ERR-NOT_503 | test | after stop the request gets 200, then never answers | failed result in both | D2 |
| TS-ERR-NOT_RESTARTED | test | the server never becomes ready | failed result | D2 |
| TS-REQ-trigger-launch-argument | process | run `scripts/acceptance/stop-check.sh` on the simulator | exit 0: status 503 and server ready again | D3 |
