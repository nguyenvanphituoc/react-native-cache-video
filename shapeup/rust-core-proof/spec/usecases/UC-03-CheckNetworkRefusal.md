---
type: usecase
feature: rust-core-proof
id: UC-03-CheckNetworkRefusal
actor: Admin
depends_on: ["[[domain-model]]", "[[ux-behavior]]"]
status: draft
---

# Use Case: CheckNetworkRefusal

## Summary
The maintainer shows that the proxy running on one iOS simulator cannot be reached at the Mac's network address.

## Preconditions
- `example/` Release is running on simulator A; the Mac has a network address; a second simulator exists.

## Input

```typescript
interface CheckNetworkRefusalInput {
  lanAddress: string;
}
```

## Steps

```
1. Find the proxy's listening port with lsof and confirm it listens on loopback addresses only (127.0.0.1 or ::1)
2. Request 127.0.0.1:<port> and confirm an answer (the control)
3. Request <network address>:<port> and confirm the connection is refused
4. Open both addresses in Safari on simulator B and keep screenshots
5. Write the result in the runtime report, with its limit: a simulator check, iOS only, not a second device over Wi-Fi
```

## Output

```typescript
interface CheckNetworkRefusalOutput {
  listener: string;
  loopbackStatus: number;
  networkRefused: boolean;
}
```

## System Flow

```
[Terminal: scripts/acceptance/lan-refusal.sh]
  → [lsof, curl, simctl openurl on simulator B]
    → [proxy on simulator A, bound to loopback]
```

## Invariants
- [INV-01] A refusal counts only when the loopback control was answered in the same run.

## Error Cases

| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `NO_LISTENER` | no listening port of the app is found | — | exit non-zero |
| `WIDE_BIND` | the app listens on any address other than 127.0.0.1 or ::1 | — | exit non-zero, naming the address |
| `NETWORK_ANSWERED` | the network address answers | — | exit non-zero |
| `NO_NETWORK_ADDRESS` | the Mac has no network address | — | exit non-zero; report reads not accepted |

## Test Surface

| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | run the script and read its order of checks | the refusal line follows an answered control | D1: INV-01 |
| TS-ERR-NO_LISTENER | process | run the script with the app terminated and launching disabled (`--no-launch`) | non-zero exit, `NO_LISTENER` | D2 |
| TS-ERR-WIDE_BIND | process | run the script | every listener line is `127.0.0.1:<port>` or `[::1]:<port>` | D2 |
| TS-ERR-NETWORK_ANSWERED | process | run the script | connection refused at the network address | D2 |
| TS-ERR-NO_NETWORK_ADDRESS | process | run with `--lan ""` | non-zero exit naming the missing address | D2 |
