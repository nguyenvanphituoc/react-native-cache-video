# Scope board — rust-core-spike

A view of the scope contracts.

| scope_id | topology | use_cases | depends_on | files | lint |
|---|---|---|---|---|---|
| rust-core | ICEBERG | UC-01 | - | 6 | ok |
| bridge-screen | LAYER_CAKE | UC-02 | - | 7 | ok |
| ios-playback | LAYER_CAKE | UC-03 | rust-core, bridge-screen | 12 | ok |
| android-playback | LAYER_CAKE | UC-04 | rust-core, bridge-screen | 14 | ok |
| measure-report | CHOWDER | UC-05, UC-06 | ios-playback, android-playback | 3 | ok |

Slices of the breadboard: V3 is `android-playback`, V4 is `ios-playback`, V5 and V6 are
`measure-report`; `rust-core` and `bridge-screen` serve V3 to V5.

Shared files between `ios-playback` and `android-playback` (`rust/Cargo.toml`, `rust/Cargo.lock`, the
spike component): the two build one at a time.
