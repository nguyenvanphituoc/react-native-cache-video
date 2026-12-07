# Baseline report: rust-proxy-foundation

Every number cell below reads `not measured` until a maintainer fills it from a run on a real phone. No
figure in this document comes from a simulator, an emulator or an estimate.

## Procedure

Run the same steps for version 0.5.1 and for the patch, on each phone listed in the tables.

1. Install a Release build of the example app (`example/`) on the phone. A Debug build is never evidence.
2. Launch the app and wait until the readiness indicator reads `ready :<port>`.
3. Press **Run timing** once to warm the path, then clear the app cache (uninstall and reinstall, or clear
   app data) so the next run starts cold.
4. Cold run: press **Run timing**. The readout shows time to first byte, total time and `hit` or `miss`.
   Record the first byte and total time as the cold numbers (expected `miss`).
5. Warm run: without clearing the cache, press **Run timing** again. Record first byte and total time as the
   warm numbers (also `miss`: the proxy fetches a playlist from the origin every time and keeps its copy for
   when the origin is unreachable, so these numbers include the origin fetch).
6. Repeat steps 3 to 5 at least three times and record the median of each number.

How each of the four numbers is collected (same on 0.5.1 and on the patch):

| Number | How it is collected |
|---|---|
| Cold first byte (ms) | the readout's first byte time on the cold run (step 4) |
| Cold total (ms) | the readout's total time on the cold run (step 4) |
| Warm first byte (ms) | the readout's first byte time on the warm run (step 5) |
| Warm total (ms) | the readout's total time on the warm run (step 5) |

First byte is the time until the response headers arrive. The hit or miss value is read from the
`RNCV_CACHE_STATUS` event for that asset and shown in the same readout. A cell is filled only from a readout seen on the phone.

## Real iPhone

| Version | Cold first byte (ms) | Cold total (ms) | Warm first byte (ms) | Warm total (ms) |
|---|---|---|---|---|
| 0.5.1 | not measured | not measured | not measured | not measured |
| patch | not measured | not measured | not measured | not measured |

## Mid-range Android phone

| Version | Cold first byte (ms) | Cold total (ms) | Warm first byte (ms) | Warm total (ms) |
|---|---|---|---|---|
| 0.5.1 | not measured | not measured | not measured | not measured |
| patch | not measured | not measured | not measured | not measured |

## Status

Without real phones this baseline is not accepted: every number cell stays `not measured`.
