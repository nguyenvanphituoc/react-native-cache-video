---
shaping: true
feature: "[[rust-core-spike]]"
status: shaped
appetite: ~5 weeks
---

# Rust core spike (Rust programme, pitch 1 remainder, part 2) — Shaping

> Sources: `shapeup/rust-proxy-foundation/` (pitch and ship report), `docs/planning/v1/`,
> code at `c5af40d` (0.5.2, merged). Shaped 2026-12-08. Start after `rust-core-proof` is merged.

## Problem Frame

Maintainers cannot yet say whether one shared Rust core is feasible: the spike was not built, there
was no Rust toolchain, and the go/no-go report says "no decision". No real phone is available.

## Appetite

~5 weeks, learning Rust included. Weeks 1-3: Rust core. Week 4: measurements. Week 5: report and slack.

## Requirements

- R2: A video held on the device plays and seeks on an iOS simulator and an Android emulator, served by a Rust core started from the library.
- R3: The size the Rust core adds is recorded for each processor type.
- R4: Results for byte-range answers, 16 KB memory pages and certificate checking are recorded.
- R5: A written provisional go/no-go names what still needs a real phone and which result would change the decision.

Requirement numbers are shared with `rust-core-proof`, which holds R0, R1 and R6.
A provisional "go" is enough to consider pitch 2 (Rust playback).

## Go criteria (set before measuring)

- R2 passes on both platforms.
- The byte-range, 16 KB page and certificate checks all pass.
- Size added: the growth of the stripped Release app binary for each processor type, compared with the same app without the Rust core; at most 3 MB.

## Rabbit Holes

- RH1: The spike growing into the data plane — a prepared sample only; no playlist rewriting, no streaming from an origin.
- RH2: The certificate check growing into an origin client — one HTTPS test request only.
- RH3: Build tooling and binding generators — hand-written bridge code, no generator.
- RH4: Simulator or emulator timings read as phone numbers — none is recorded as a performance figure.
- RH5: Spike code reaching the npm package — `package.json` publishes `android/` and `ios/`, so the spike branch is never merged.
- RH8: The earlier iOS builds needed an `IPHONEOS_DEPLOYMENT_TARGET=15.1` override.

## No-goes

- Merging spike code into `main`; only the report is copied there.
- Playlist rewriting or origin streaming in Rust (pitch 2).
- Publishing Rust binaries, or publishing anything to npm.
- Baseline performance numbers and start time on a phone: they wait for real phones.

## Selected Shape — Spike on a side branch, started from the library

Rationale: it proves the core can start from the library without reaching users. Rejected: a
standalone spike app (does not prove R2).

### Parts

- A3 Rust core — a Rust server serves a prepared sample, started through hand-written bridge code.
- A4 Measurements — size per processor type, byte ranges, 16 KB pages, one HTTPS request with the platform certificate verifier.
- A5 Report — the provisional go/no-go.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R2 | Rust core plays and seeks | A3 | ✅ simulator and emulator only |
| R3 | Size per processor type | A4 | ✅ |
| R4 | Ranges, 16 KB pages, certificates | A4 | ✅ |
| R5 | Provisional go/no-go | A5 | ✅ |

## Dependencies

- Rust is not installed. `rustup` (with a `rust-toolchain.toml` on the spike branch) is installed only after the maintainer agrees.
- A 16 KB page emulator image may need to be downloaded.

## Unknowns → Spike Needed?

None before building. The Rust questions are the content of A3 and A4.
