---
shaping: true
feature: "[[rust-cache-index]]"
status: draft
---

# Cache index in Rust — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Host app | Both host apps |
| P2 | Library JavaScript | Public calls, MP4 downloads, prefetch |
| P3 | Rust core | Index, eviction, server |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player and list (existing) | → N7 | — |
| U2 | P1 | Remove video and clear cache controls | → N1 | — |
| U3 | P1 | Cache status readout (existing) | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P2 | `clearCache`, `removeCachedVideo`, policy choice | → N4 | → U3 |
| N2 | P2 | MP4 download and prefetch report their files | → N4 | — |
| N3 | P3 | At start: migrate the old registry, reconcile with the disk | → S1, → S2 | — |
| N4 | P3 | Index commands: register, remove, clear, set limit | → S1, → N5 | → N1 |
| N5 | P3 | Eviction by the chosen built-in policy, skipping files in use | → S1, → S2 | — |
| N6 | P3 | Events back to JavaScript | — | → U3 |
| N7 | P3 | Server marks a video in use and records access | → N4, → N6 | → U1 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P3 | Index file | N3, N4, N5, N7 |
| S2 | P3 | Cache folder | N3, N7 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Host app"]
    U1["U1 player"]
    U2["U2 remove"]
    U3["U3 status"]
  end
  subgraph P2["P2: Library JavaScript"]
    N1["N1 public calls"]
    N2["N2 downloads"]
  end
  subgraph P3["P3: Rust core"]
    N3["N3 migrate"]
    N4["N4 commands"] --> N5["N5 evict"]
    N7["N7 serve"] --> N4
    N6["N6 events"]
  end
  U1 --> N7
  U2 --> N1 --> N4
  N2 --> N4
  N7 --> N6
  N6 -.-> U3
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | Old cache carried over | A1, A2 | U1, N3, N7, S1 | Upgrade, then replay with the origin off |
| V2 | Count limit | A3 | N4, N5 | With a limit of 2, the third video evicts the least used one |
| V3 | Size limit while busy | A3 | N5 | Block JavaScript; the folder stays within the limit |
| V4 | Public calls | A4 | U2, U3, N1, N6 | Remove a video mid-download; it stays gone |
| V5 | JavaScript downloads | A4 | N2 | A prefetched list and an MP4 appear in the index and are evicted with it |
| V6 | Old code settled | A5 | N4 | Unused registry code removed; both apps pass the release runs |
