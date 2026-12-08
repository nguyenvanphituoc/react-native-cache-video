---
schema_version: 1
feature: rust-core-proof
source: shapeup/rust-core-proof/shaping/shaping.md
---

# Requirements registry — rust-core-proof

Atomic clauses from the committed pitch `shapeup/rust-core-proof/shaping/shaping.md`. Ids are frozen.
A pitch clause `R<n>` keeps `REQ-<n>`; clauses from the pitch's Parts section take numbers above the
highest `R<n>` (R6).

| REQ-id | clause (verbatim) | source | status | note |
|---|---|---|---|---|
| REQ-0 | Release builds of both host apps run on an iOS simulator and an Android emulator. | shaping.md R0 | covered | |
| REQ-1 | On an iOS simulator, a request still waiting when the server stops is answered with 503. | shaping.md R1 | covered | |
| REQ-6 | The proxy refuses a request sent to the Mac's local network address. | shaping.md R6 | covered | iOS only (pitch no-go for Android) |
| REQ-7 | let the React Native CLI Android app reach `127.0.0.1` over HTTP in Release, loopback only. | shaping.md Parts A1 | covered | |
| REQ-8 | a stop check in the example app | shaping.md Parts A2 | covered | |
