---
shaping: true
feature: "[[rust-extras]]"
status: draft
---

# Optional extras — Breadboard

Build only the slices of the parts picked at betting.

## Places

| ID | Place | Description |
|----|-------|-------------|
| P1 | Host app | Both host apps |
| P2 | Library JavaScript | Hooks and options |
| P3 | Rust core | Server, downloads, index |
| P4 | Platform network client | OkHttp on Android, URLSession on iOS |

## UI Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| U1 | P1 | MP4 player | → N2 | — |
| U2 | P1 | Scrolling video list (add to `example-expo/` if A2 is picked) | → N3 | — |
| U3 | P1 | HLS player on a weak network | → N5 | — |
| U4 | P1 | Option to use the app's network client | → N1 | — |

## Code Affordances

| ID | Place | Description | Wires Out | Returns To |
|----|-------|-------------|-----------|------------|
| N1 | P2 | Options passed to the core | → N6 | — |
| N2 | P3 | MP4 route: ranges, one download, cache | → N6, → S1 | → U1 |
| N3 | P2 | `usePrefetch` hands the window to the core | → N4 | — |
| N4 | P3 | Prefetch queue: order, cancel, yield to playback | → N6, → S1 | — |
| N5 | P3 | Resume a broken download with a range request | → N6, → S1 | → U3 |
| N6 | P3 | Origin fetch interface | → N7 | → N2, → N4, → N5 |
| N7 | P4 | Native fetch implementation | — | → N6 |

## Data Stores

| ID | Place | Store | Read by |
|----|-------|-------|---------|
| S1 | P3 | Cache folder and index | N2, N4, N5 |

## Wiring Diagram

```mermaid
flowchart LR
  subgraph P1["P1: Host app"]
    U1["U1 MP4"]
    U2["U2 list"]
    U3["U3 weak network"]
    U4["U4 option"]
  end
  subgraph P2["P2: Library JavaScript"]
    N1["N1 options"]
    N3["N3 window"]
  end
  subgraph P3["P3: Rust core"]
    N2["N2 MP4"]
    N4["N4 prefetch"]
    N5["N5 resume"]
    N6["N6 fetch"]
  end
  subgraph P4["P4: Platform client"]
    N7["N7 native fetch"]
  end
  U1 --> N2 --> N6
  U2 --> N3 --> N4 --> N6
  U3 --> N5 --> N6
  U4 --> N1 --> N6
  N6 --> N7
```

## Slicing

| # | Slice | Mechanism | Affordances | Demo |
|---|-------|-----------|-------------|------|
| V1 | MP4 plays and caches once | A1 | U1, N2, N6 | The origin log shows one download; replay works offline |
| V2 | Prefetch while busy | A2 | U2, N3, N4 | Block JavaScript; upcoming videos still warm |
| V3 | Resume after loss | A3 | U3, N5 | Cut the origin mid-segment; the next request asks only for the rest |
| V4 | App network rules | A4 | U4, N1, N6, N7 | A request carries a header added by the app's own client on both platforms |
