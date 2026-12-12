---
shaping: true
feature: "[[rust-release]]"
status: shaped
---

# Rust release — Breadboard

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Host app | Both host apps, on simulators and emulators |
| P2 | Library | JavaScript and Rust core |
| P3 | Release pipeline | Continuous integration and the npm package |
| P4 | Fresh consumer app | A new app that installs the packed package |
| P5 | Repository documents | README, changelog, test and comparison reports |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | Video player (existing) | → N2 | — |
| U2 | P1 | Run timing readout (existing) | → N6 | — |
| U3 | P4 | Install, build and play | → N4 | — |
| U4 | P3 | Publish run result | → N5 | — |
| U5 | P5 | Security result, comparison table, release notes | — | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P2 | Make a secret at start and put it in proxy addresses | → N2 | → U1 |
| N2 | P2 | Core refuses a request without the secret, for a private origin, or over a limit | → S1 | → U1 |
| N3 | P3 | Build the iOS framework and Android libraries from the tag | → S2 | — |
| N4 | P4 | Podspec, Gradle and Expo plugin pick up the prebuilt binaries | → S2 | → U3 |
| N5 | P3 | Pack check and publish | → N3 | → U4 |
| N6 | P1 | Timing, memory, hit rate and start time on a virtual device | → S3 | → U2 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P2 | Cache folder | N2 |
| S2 | P3 | Packed package | N4 |
| S3 | P5 | Comparison report | U5 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Host app"]
    U1["U1 player"]
    U2["U2 timing"] --> N6["N6 measure"]
  end
  subgraph P2["P2: Library"]
    N1["N1 secret"] --> N2["N2 refuse"]
  end
  subgraph P3["P3: Pipeline"]
    U4["U4 publish result"]
    N5["N5 publish"] --> N3["N3 build"]
  end
  subgraph P4["P4: Consumer app"]
    U3["U3 install and play"] --> N4["N4 wiring"]
  end
  subgraph P5["P5: Documents"]
    U5["U5 reports"]
  end
  U1 --> N2
  N3 --> N4
  N6 --> U5
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | Protected address | A1 | U1, N1, N2 | Play works; the same request without the secret is refused |
| V2 | Install without Rust | A2 | U3, N4 | A fresh React Native CLI app and a fresh Expo app install the packed file and play |
| V3 | Build from the tag | A3 | U4, N3, N5 | A dry-run publish builds every binary and lists the package contents |
| V4 | Limits and default | A4 | N2 | A private origin and an over-limit request are refused; both apps still play with the option on and off |
| V5 | Matrix | A5 | U1, U2, N6 | Release runs recorded on virtual devices |
| V6 | Security and comparison | A5 | U5, S3 | Findings closed or accepted; comparison table filled |
| V7 | Release preparation | A6 | U4, U5 | Version, notes and README are ready; nothing is published |

## Build notes

- Compare on the same virtual devices with the option off and on.
