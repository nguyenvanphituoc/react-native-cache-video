---
shaping: true
feature: "[[rust-core-proof]]"
status: shaped
appetite: ~1 week
---

# Release and runtime checks (Rust programme, pitch 1 remainder, part 1) — Shaping

> Sources: `shapeup/rust-proxy-foundation/` (pitch and ship report), code at `c5af40d` (0.5.2, merged).
> Shaped 2026-12-08. The Rust spike is a separate pitch: `rust-core-spike`.

## Problem Frame

The proxy fixes are merged, but the release has not been observed running as a Release build in both
host apps, and some of its behaviour was never seen at runtime. No real phone is available.

## Appetite

~1 week. These checks need no Rust.

## Requirements

- R0: Release builds of both host apps run on an iOS simulator and an Android emulator.
- R1: On an iOS simulator, a request still waiting when the server stops is answered with 503.
- R6: The proxy refuses a request sent to the Mac's local network address.

Requirement numbers are shared with `rust-core-spike`, which holds R2 to R5.

## Rabbit Holes

- RH4: Simulator or emulator timings read as phone numbers — none is recorded as a performance figure.
- RH6: Release checks growing into acceptance tooling — builds and observation by hand or short scripts.
- RH7: All iOS simulators share the Mac's network, so a second simulator reaching `127.0.0.1` is expected and is not a finding.
- RH8: The earlier iOS builds needed an `IPHONEOS_DEPLOYMENT_TARGET=15.1` override.

## No-goes

- Any Rust code (pitch `rust-core-spike`).
- Baseline performance numbers and the iOS Local Network prompt: they wait for real phones.
- Publishing to npm.
- A local-network refusal check on Android.
- An oldest-and-newest system matrix.

## Selected Shape — Check the merged code on simulator and emulator

Rationale: the checks need no Rust and unblock the release.

### Parts

- A1 Release check — build and observe both host apps in Release on both platforms; let the React Native CLI Android app reach `127.0.0.1` over HTTP in Release, loopback only.
- A2 Runtime checks — a stop check in the example app, and a refusal check with two iOS simulators plus `lsof`.

The stop check needs a request that is held open (a handler or origin that does not answer), and
stopping also stops the provider's shared server, so the check restarts it or the app is relaunched.

Small defects found by A1 or A2 are fixed here; a large one becomes its own raw idea.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | Release builds run | A1 | ✅ |
| R1 | 503 on stop (iOS) | A2 | ✅ |
| R6 | Local network address refused (iOS) | A2 | ✅ |

## Unknowns → Spike Needed?

None.
