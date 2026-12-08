---
type: ux-behavior
feature: rust-core-proof
tags: [spec]
status: draft
---

# UX behaviour

## Screen: HostApps (P1)

| Element | Source | idle | loading | success | error |
|---|---|---|---|---|---|
| Video player | U1 | thumbnail | thumbnail until the proxied address is known | video frames advance | thumbnail stays |
| Readiness text | U2 | `idle` | `starting` | `ready :<port>` | `failed` with the reason |
| "Run stop check" button and result (`example/`, iOS) | U3 | button enabled, no result | `Checking…`, button disabled | `waiting request answered 503; server ready again` | `stop check failed: <what was seen>` |

Test ids: `readiness-indicator` (both apps), `stop-check-button`, `stop-check-result`.
`example-expo/` has no readiness text today; it gains one so both apps show the server state.
The stop check also starts by itself when the app is launched on iOS with the argument `-RNCV_RUN_STOP_CHECK 1`, and stores its outcome in the app's user defaults under `RNCV_STOP_CHECK_RESULT`.

## Screen: SecondSimulator (P2)

| Element | Source | idle | success | error |
|---|---|---|---|---|
| Safari on a second iOS simulator | U4 | blank page | the Mac's network address cannot connect; `127.0.0.1` shows the proxy's answer (400 without an origin) | the network address shows an answer |

## Screen: MaintainerTerminal (P3)

| Element | Source | idle | loading | success | error |
|---|---|---|---|---|---|
| Check script output | U7 | prompt | build and observe lines | one `PASS` line per check, exit 0 | a `FAIL` line naming the check and channel, non-zero exit |

## Screen: CheckReports (P6)

| Element | Source | success | error |
|---|---|---|---|
| Check report | U8 | each check reads `pass` with the command and the evidence seen | a check not run or failed reads `not accepted` with the reason |

Files: `docs/baseline/rust-core-proof-release.md`, `docs/baseline/rust-core-proof-runtime.md`.

## Deferred Places

None.
