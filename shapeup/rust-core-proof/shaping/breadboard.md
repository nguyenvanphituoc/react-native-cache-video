---
shaping: true
feature: "[[rust-core-proof]]"
status: breadboarded
---

# Release and runtime checks — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Host apps | `example/` and `example-expo/` on a simulator or emulator |
| P2 | Second iOS simulator | Safari, on the same Mac |
| P3 | Maintainer terminal | Build and `lsof` output |
| P4 | Native proxy and library | Existing code |
| P6 | Repository documents | Check report |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player (existing) | → N1 | — |
| U2 | P1 | Readiness indicator `ready :<port>` (existing) | — | — |
| U3 | P1 | "Run stop check" button and result (new, `example/`) | → N3 | — |
| U4 | P2 | Safari: the Mac's network address, then `127.0.0.1` | → N1 | — |
| U7 | P3 | Release build and `lsof` output | → N5 | — |
| U8 | P6 | Check report | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P4 | Server start bound to `127.0.0.1` (existing) | — | port → U2; answer or refusal → U4 |
| N2 | P1 | `example/` Android Release: cleartext to loopback only | — | playback → U1 |
| N3 | P1 | Stop check: send a request that stays waiting, call stop, record the status | → S1, → N4 | → U3 |
| N4 | P4 | `stop()` answers waiting requests with 503 (existing) | → S1 | → N3 |
| N5 | P3 | Release build and launch of both apps on both platforms | → N2 | → U7 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P4 | Waiting requests | N4 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Host apps"]
    U1["U1 player"]
    U2["U2 readiness"]
    U3["U3 stop check"] --> N3["N3 pending request and stop"]
    N2["N2 loopback cleartext"]
  end
  subgraph P2["P2: Second simulator"]
    U4["U4 Safari"]
  end
  subgraph P3["P3: Terminal"]
    U7["U7 output"] --> N5["N5 Release builds"]
  end
  subgraph P4["P4: Native proxy"]
    N1["N1 local start"]
    N4["N4 stop 503"]
  end
  U1 --> N1
  U4 --> N1
  N1 -.-> U2
  N3 --> N4
  N4 -.-> N3
  N5 --> N2
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | Release runs | A1 | N2, N5, U1, U2, U7, U8 | Both apps play video in Release on both platforms |
| V2 | Runtime checks | A2 | N1, N3, N4, S1, U3, U4, U8 | The stop check shows 503; Safari is refused on the network address and answered on `127.0.0.1` |

## Build notes

- Branch from `origin/main`.
