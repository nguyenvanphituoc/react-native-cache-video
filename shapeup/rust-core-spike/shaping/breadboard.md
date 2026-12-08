---
shaping: true
feature: "[[rust-core-spike]]"
status: breadboarded
---

# Rust core spike — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Host app | `example/` on a simulator or emulator |
| P3 | Maintainer terminal | Measurement output |
| P5 | Spike (side branch) | Rust core, bridge, build scripts, spike screen |
| P6 | Repository documents | Go/no-go report |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player (existing) | → N8 | — |
| U5 | P5 | "Play from Rust core" button | → N6 | — |
| U6 | P5 | Rust start result and certificate result readout | — | — |
| U7 | P3 | Size and 16 KB output | → N10 | — |
| U9 | P6 | Provisional go/no-go report | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N6 | P5 | Spike method on the TurboModule | → N7 | → U1 |
| N7 | P5 | Rust start through JNI (Android) and a C interface (iOS) | → N8, → N9 | → U6 |
| N8 | P5 | Rust server on `127.0.0.1` with byte ranges, reads the sample folder | → S2 | → U1 |
| N9 | P5 | One HTTPS request using the platform certificate verifier | — | → U6 |
| N10 | P5 | Size per processor type and 16 KB page check | — | → U7 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S2 | P5 | Prepared sample folder (HLS with relative addresses, one MP4) | N8 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Host app"]
    U1["U1 player"]
  end
  subgraph P3["P3: Terminal"]
    U7["U7 output"]
  end
  subgraph P5["P5: Spike branch"]
    U5["U5 play from Rust"] --> N6["N6 bridge"] --> N7["N7 Rust start"] --> N8["N8 Rust server"]
    N7 --> N9["N9 certificate check"]
    N9 -.-> U6["U6 readout"]
    N10["N10 size and pages"]
  end
  U7 --> N10
  U1 --> N8
  N8 -.-> U1
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V3 | Rust plays on Android | A3 | U1, U5, N6, N7, N8, S2 | The sample plays and seeks on the emulator |
| V4 | Rust plays on iOS | A3 | U5, N6, N7, N8 | The same on the simulator |
| V5 | Measurements | A4 | N9, N10, U6, U7 | Certificate result on screen; sizes and 16 KB pages printed |
| V6 | Go/no-go | A5 | U9 | The report applies the go criteria and lists what needs a phone |

## Build notes

- Open the run on a side-branch checkout cut from `origin/main`. The branch is never merged.
- After the run, copy the go/no-go report to `docs/baseline/rust-go-no-go.md` on `main`.
