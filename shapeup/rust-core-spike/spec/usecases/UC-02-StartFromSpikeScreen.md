---
type: usecase
feature: rust-core-spike
id: UC-02-StartFromSpikeScreen
actor: Admin
status: accepted
---

# Use Case: start the Rust core from the library and play

## Summary
The maintainer presses "Play from Rust core"; the app calls the library, shows the result and plays
the sample from the returned port.

## Input
See `rustSpikeStart` in [[contracts/rust-core.contract]].

## Steps
1. Call the library's `rustSpikeStart` with one `https://` address.
2. Show the port and the certificate result in the readout.
3. Play the HLS sample, seek, mark the result; then the MP4.

## Output
The readout and the marks in the request log. See [[ux-behavior#HostPlayer (P1)]].

## Error Cases
| Error Code | Condition | HTTP Status | Handling |
|---|---|---|---|
| `RUST_START_FAILED` | the call rejects | - | readout shows `rust: failed RUST_START_FAILED`, no player source |

## Test Surface
| ID | Oracle | Probe | Expect | Source |
|---|---|---|---|---|
| TS-ERR-RUST_START_FAILED | test | render the section with a rejecting native mock | readout names the code, player has no source | D2 |
| TS-REQ-result-shape | test | render with a resolving mock | readout shows port and certificate text, player source is `http://127.0.0.1:<port>/sample/index.m3u8` | D3 |
| TS-NOGO-03 | test | read `package.json` after the run | version unchanged and no publish step added (pitch no-go: nothing published) | D4 |
