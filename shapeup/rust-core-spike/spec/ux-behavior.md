---
type: ux-behavior
feature: rust-core-spike
---

# Behaviour per place

## SpikeSection (P5, shown in the example app)

A section of the example app with the button "Play from Rust core" (U5, `spike-play-button`) and a
text readout (U6, `spike-readout`). On a spike build it starts once on its own, so a script can check
it without taps; the button runs it again.

| State | Readout |
|---|---|
| idle | `rust: not started` |
| loading | `rust: starting` |
| success | `rust: port <n>` and `certificate: ok ...` |
| error | `rust: failed <code>`, or `certificate: failed: ...` |

## HostPlayer (P1)

The video player (U1, `spike-player`) in the same section, fed the Rust address directly, without the
library's cache hook.

| State | Behaviour |
|---|---|
| idle | no source |
| loading | source set, waiting for the first frame |
| success | plays the HLS sample, seeks forward by script, plays on; then the same with the MP4 |
| error | the error is shown in the readout and marked in the request log |

After each step the app marks the server: `GET /__mark?<event>` with `hls-playing`, `hls-seek-ok`,
`mp4-playing`, `mp4-seek-ok`, or `error-<source>`. A seek is `ok` only when playback progresses past
the target after the seek.

## Terminal (P3)

The measurement script prints, per processor type, the size of the Rust core's contribution and the
page alignment (U7, `spike-measure-output`).

| State | Behaviour |
|---|---|
| success | a table, exit 0, even when a criterion fails |
| error | names what is missing (build, baseline, tool), exit not 0 |

## Report (P6)

`docs/baseline/rust-go-no-go.md` (U9, `go-no-go-report`).

| State | Behaviour |
|---|---|
| success | every section has a measured value, or `not measured` with the reason, and a provisional verdict |

## Deferred Places

None.
