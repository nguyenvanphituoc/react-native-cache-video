---
type: usecase
feature: rust-proxy-foundation
id: UC-01-StartLocalOnly
bounded_context: local-proxy
actor: System
entities: [ProxyServer]
repositories: [NativeProxyServer]
domain_events_emitted: []
tags: [A1, security]
depends_on: ["[[../domain-model]]", "[[../ux-behavior]]", "[[../contracts/native-proxy-server.contract]]"]
status: ready
---

# Use Case: Start the proxy on the phone only

## Summary
The library starts the native proxy so that only the phone itself can reach it, with no network announcement.
Breadboard: N1, N2, U1, U2, U5. Requirements: REQ-0, REQ-1, REQ-9, REQ-20.

## Preconditions
- A host app calls the library's start (unchanged API) with a port and a service name.

## Input
```typescript
interface StartLocalOnlyInput { port: number; serviceName: string } // serviceName accepted, ignored
```

## Steps
```
1. JavaScript calls native start(port, serviceName) (unchanged).
2. Android: CacheVideoHttpProxyModule creates Server bound to 127.0.0.1:port (NanoHTTPD hostname constructor).
3. iOS: GCDWebServer options set Port and BindToLocalhost = YES; no BonjourName option.
4. serviceName is not used by either platform.
5. start resolves the bound port (unchanged).
```

## Output
```typescript
type StartLocalOnlyOutput = number; // bound port, unchanged
```

## System Flow
```
[P1 host app → start()] → [N1 Android Server(127.0.0.1) | N2 iOS BindToLocalhost] → listening on loopback → U2 ready
[P4 U5 other device] → phone address:port → refused
```

## Invariants
- [INV-01] The proxy listens on the loopback interface only, on both platforms.
- [INV-02] The proxy never advertises a network service (no Bonjour name on iOS).
- [INV-03] `start(port, serviceName)` keeps its signature; any non-empty service name is accepted and ignored.

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `PORT_BIND_FAILED` | bind fails (existing) | — | start rejects, unchanged |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-INV-01 | process | Android JVM test: start the server, read its bound host; iOS: build the library and inspect the options it passes | Android host is `127.0.0.1`; iOS options carry `BindToLocalhost` true | D1: INV-01 |
| TS-INV-02 | process | iOS library compile with the start options; search the start options for a Bonjour key | no `GCDWebServerOption_BonjourName` set | D1: INV-02 |
| TS-INV-03 | test | `yarn jest` start tests calling start with a service name | start resolves the port, signature unchanged | D1: INV-03 |
| TS-ERR-PORT_BIND_FAILED | test | existing server-start tests | still reject with the existing code | D2 |
| TS-NOGO-01 | process | attempt a request from another device (manual; P4) | refused; recorded as manual check, not accepted without a second device | D4: pitch R0 build note |

## Integration Points
- ← [[../ux-behavior#OtherDevice-Request]] — U5
- → [[UC-02-NativeRequestIntake]] — requests reach intake
