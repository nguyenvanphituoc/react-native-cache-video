---
type: domain-model
feature: rust-core-proof
tags: [spec]
status: draft
---

# Domain model

## Terms

- **Cell** — one host app (`example/` or `example-expo/`) on one platform (iOS simulator or Android emulator).
- **Release build** — the Release configuration. A Debug build is never evidence.
- **Channels** — what proves a cell: result (process alive after 30 seconds, two different video frames), state (server ready), log (no crash, no unhandled JavaScript error, no blocked request to `127.0.0.1`).
- **Waiting request** — a request the proxy accepted and has not answered.
- **Check report** — a committed markdown file stating, per check, what was run and what was seen. A check that could not run is `not accepted` with its reason, never a pass.

## Rules

- A report line is written only from an observation made in that run.
- Evidence files (logs, screenshots) go under `artifacts/acceptance/` and are not committed.
- No simulator or emulator timing is recorded as a performance figure.
