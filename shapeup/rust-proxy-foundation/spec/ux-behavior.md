---
type: ux-spec
feature: rust-proxy-foundation
lens: standard
depends_on: ["[[_index]]", "[[domain-model]]"]
status: ready
---

# UX behaviour

One screen per breadboard Place that owns UI affordances: P1, P4, P5, P6. P2 and P3 own code affordances only.
No Place is deferred.

## ExampleApp-Timing (P1 Example app)

Affordances: U1 video player (existing), U2 readiness indicator (existing), U3 "Run timing" button (new),
U4 times and cache hit/miss readout (new).

| State | U3 Run timing | U4 readout |
|---|---|---|
| idle (server not ready) | disabled | "Server not ready" |
| idle (server ready) | enabled | empty, or the last result |
| loading | disabled, label "Timing…" | "Measuring…" |
| success | enabled | time to first byte in ms, total time in ms, `hit` or `miss` |
| error | enabled | the error message, no numbers |

Test ids: `run-timing-button` (button), `timing-readout` (text). U2 keeps its existing id.
Rules: the readout never shows a number that was not measured in this run of the app.

```
[U2 ready] → tap U3 → loading → fetch proxied URL (N9) → RNCV_CACHE_STATUS (N10) → success: U4 shows ms + hit/miss
                                                   └→ failure → error: U4 shows message
```

## OtherDevice-Request (P4 Another device)

Affordance: U5 — a request from another device on the same Wi-Fi to `http://<phone address>:<port>/`.

| State | Expected |
|---|---|
| server running on the phone | connection refused or times out; no bytes served |
| server stopped | connection refused |

Observable only with a second device (manual check; pitch build notes).

## Spike-RustCore (P5 Spike, side branch)

Affordances: U8 "Play from Rust core" button, U9 start time and certificate result readout; U1 plays the sample.

| State | U8 | U9 |
|---|---|---|
| idle | enabled | empty |
| loading | disabled | "Starting…" |
| success | enabled | start time in ms, certificate check `ok` or the failure reason; U1 plays and seeks the sample |
| error | enabled | the error from the bridge or the Rust core |

Test ids: `play-from-rust-button` (button), `rust-spike-readout` (text). Exists on the side branch only.

## Documents (P6 Repository documents)

| Affordance | Document | Empty state |
|---|---|---|
| U6 | release notes for the patch: what changed, upgrade needs no code change, unsafe custom keys download again once | — |
| U7 | baseline report: procedure, then a table per phone and version (0.5.1, patch) for the four numbers | each number cell reads "not measured" until a run on a real phone fills it |
| U10 | go/no-go report: one section per item of R8 and a recommendation | the recommendation reads "no decision: spike not run" until spike data exists |
