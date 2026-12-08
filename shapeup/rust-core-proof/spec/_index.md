---
type: index
feature: rust-core-proof
tags: [spec]
status: draft
---

# Spec — Release and runtime checks

Pitch: `shapeup/rust-core-proof/shaping/shaping.md` (appetite ~1 week, lite lens).

The merged proxy release is observed running in Release in both host apps, and two behaviours not yet
seen at runtime are checked on iOS simulators. No library behaviour changes unless a check finds a small defect.

| Document | What it holds |
|---|---|
| [[domain-model]] | The words and rules of the checks |
| [[ux-behavior]] | One screen per breadboard Place |
| [[usecases/_index]] | Three use cases |

## Boundaries

- In: Release builds (two apps, two platforms), a stop check, a local network refusal check, one check report per flow.
- Out: Rust code, performance numbers, the iOS Local Network prompt, an Android refusal check, an oldest/newest system matrix, npm publishing.
