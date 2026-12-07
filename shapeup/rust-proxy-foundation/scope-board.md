# Scope board — rust-proxy-foundation

| scope_id | topology | use_cases | depends_on | files | lint |
|---|---|---|---|---|---|
| native-proxy | ICEBERG | UC-01-StartLocalOnly, UC-02-NativeRequestIntake | — | android/src/main/java/com/cachevideo/**, android/src/test/**, android/build.gradle, ios/CacheVideoHttpProxy.mm, ios/CacheVideoHttpProxy.h | ok |
| safe-file-names | LAYER_CAKE | UC-04-SafeCacheFileNames | — | 5 | ok |
| bridge-dispatch | LAYER_CAKE | UC-03-DispatchToHandler | safe-file-names | 4 | ok |
| baseline-timing | LAYER_CAKE | UC-06-RunTimingBaseline | — | 5 | ok |
| patch-release | CHOWDER | UC-05-ReleasePatch | native-proxy, bridge-dispatch, safe-file-names | 3 | ok |
| rust-spike | ICEBERG | UC-07-PlayFromRustCore, UC-08-SpikeMeasurements | — | none (side branch) | ⚠ fixtures TBD |
| go-no-go-report | CHOWDER | UC-09-GoNoGoReport | rust-spike, baseline-timing | 1 | ok |

Breadboard slices: V1, V2 → native-proxy + bridge-dispatch; V3 → safe-file-names; V4 → patch-release;
V5 → baseline-timing; V6, V7, V8 → rust-spike; V9 → go-no-go-report.
