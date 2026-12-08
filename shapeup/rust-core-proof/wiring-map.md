---
schema_version: 1
feature: rust-core-proof
entry_point: src/index.tsx
---

# Wiring map — rust-core-proof

## Wiring

| use_case | engine | wiring_seam | entry_call_site | affordance |
|---|---|---|---|---|
| UC-01-RunReleaseBuilds | scripts/acceptance/release-cells.sh | command run by the maintainer; builds the host apps that render CacheManagerProvider | src/index.tsx — provider exported to example/src/App.tsx and example-expo/src/App.tsx | U7 terminal (P3) → U1, U2 (P1) → U8 (P6) |
| UC-02-RunStopCheck | example/src/checks/stopCheck.ts | StopCheck component calls it on button press or iOS launch argument | src/index.tsx — public server hooks used by example/src/App.tsx | U3 Run stop check (P1) |
| UC-03-CheckNetworkRefusal | scripts/acceptance/lan-refusal.sh | command run by the maintainer against the running example app | src/index.tsx — the server the provider starts in example/src/App.tsx | U7 terminal (P3) → U4 Safari (P2) → U8 (P6) |

## Deviations

- UC-01 and UC-03 are operations on the built apps, not library code. Their engine is a script; it attaches to the entry point through the host app it builds or probes.
- The stop check lives in the example app, not the library: the library gains no public interface.
