---
schema_version: 1
feature: rust-release
entry_point: "src/index.tsx"
---

# Plan — rust-release

With `rustPlayback` on, the proxy address carries a secret made at each start, the core refuses private
origins and oversized answers, and the core ships inside the npm package so a consumer needs no Rust.
The release pipeline, the notes and the evidence (Release runs, comparison, security test) are prepared.
Nothing is published, tagged or merged.

## Requirements

| req | clause | source |
|---|---|---|
| REQ-1 | Another app on the same device cannot use the proxy to fetch an address or read a cached video: a request without this start's secret is refused | R0, A1 |
| REQ-2 | The core refuses a request for a private or loopback origin | R8, A4 |
| REQ-3 | The core limits response size, open connections and waiting time | R9, A4 |
| REQ-4 | A consumer builds with the packed package and no Rust toolchain, CLI and Expo, iOS and Android | R1, A2 |
| REQ-5 | Release builds of both host apps play from the core on both platforms with Android minification on | R2, A5 |
| REQ-6 | Playback, seeking and refusal of a bad certificate are observed on an iOS simulator and an Android emulator | R3, A5 |
| REQ-7 | A security test by an agent that did not write the code is recorded, each finding fixed or accepted in writing | R4, A5 |
| REQ-8 | A comparison with the JavaScript proxy records five measurements on both virtual devices | R5, A5 |
| REQ-9 | The publish workflow builds the binaries from the release tag before it publishes | R6, A3 |
| REQ-10 | The version number, release notes and Security section state what ships | R7, A6 |
| REQ-11 | The JavaScript proxy never keeps the answer to a range without an end under the whole file's name | carried from pitch 2 |
| REQ-12 | A Rust method called from JavaScript with a missing argument does not end the iOS app | carried from pitch 2 |

## Cases

| case | req | kind | given | expect | check |
|---|---|---|---|---|---|
| REQ-1.1 | REQ-1 | happy | a master playlist through a server with a secret | every rewritten address carries it and plays | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-1.2 | REQ-1 | boundary | this start's 32 hex characters cut to 31, extended to 33, and with the last character changed | 403, no origin request, nothing written | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-1.3 | REQ-1 | invalid | no `__rncv_secret`, `__rncv_secret=` empty, the right value together with `__rncv_secret=00000000000000000000000000000000` | 403, no origin request | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-1.4 | REQ-1 | state | the server restarted | a new secret, the old one refused, the cached file is served under the same cache name | `yarn jest src/__tests__/rust-secret.test.ts` |
| REQ-1.5 | REQ-1 | failure | the secret cannot be made or read | the server is not reported ready and playback falls back to the origin address | `yarn jest src/__tests__/rust-secret.test.ts` |
| REQ-1.6 | REQ-1 | invalid | the server the app's `rustStart` starts, asked with no secret and with a wrong one | 403, no origin request; with the secret `rustSecret` gives, the address is fetched | `cargo test --manifest-path rust/Cargo.toml --test secret` |
| REQ-2.1 | REQ-2 | happy | `93.184.216.34`, `8.8.8.8`, `[2606:4700::1111]` | fetched | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-2.2 | REQ-2 | boundary | `10.0.0.0`/`10.255.255.255`, `172.16.0.0`/`172.31.255.255`, `192.168.0.0`/`192.168.255.255`, `127.0.0.1`, `169.254.0.1`, `100.64.0.0`/`100.127.255.255`, `0.0.0.0`; outside: `9.255.255.255`, `11.0.0.0`, `172.15.255.255`, `172.32.0.0`, `100.63.255.255`, `100.128.0.0` | inside refused, outside allowed | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-2.3 | REQ-2 | invalid | `localhost`, `foo.localhost`, `[::1]`, `[::]`, `[fc00::1]`, `[fe80::1]`, `[::ffff:127.0.0.1]`, `2130706433`, `0x7f.1`, a name whose lookup gives `10.0.0.1` | refused with 403, nothing connected | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-2.4 | REQ-2 | state | a public origin that redirects to a private address | refused | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-2.5 | REQ-2 | failure | a name that does not resolve | 502 unreachable, as before | `cargo test --manifest-path rust/Cargo.toml --test private_origin` |
| REQ-3.1 | REQ-3 | happy | answers under every limit | served as before | `cargo test --manifest-path rust/Cargo.toml --test limits` |
| REQ-3.2 | REQ-3 | boundary | a playlist of exactly 8 MiB and of 8 MiB + 1; a file of exactly the file limit (2 GiB, set low in the test) and one byte more; the same for a `bytes=0-99` part | exactly passes, one more is refused and nothing is kept | `cargo test --manifest-path rust/Cargo.toml --test limits` |
| REQ-3.3 | REQ-3 | invalid | an answer that declares no length and grows past the limit | cut, nothing kept | `cargo test --manifest-path rust/Cargo.toml --test limits` |
| REQ-3.4 | REQ-3 | state | 65 connections where the limit is 64 | the extra one waits and is answered when a slot frees | `cargo test --manifest-path rust/Cargo.toml --test limits` |
| REQ-3.5 | REQ-3 | failure | an origin that sends nothing, and one that stops half way, for longer than the waiting limit (30 s, 1 s in the test) | 502, nothing kept | `cargo test --manifest-path rust/Cargo.toml --test limits` |
| REQ-4.1 | REQ-4 | happy | a React Native CLI app and an Expo app made outside the repository, the `npm pack` tarball installed as an ordinary dependency, no `cargo` on the path | both build on Android and iOS with only what the README tells a consumer to do, and each of the four cells plays once with the core answering | `bash scripts/release/consumer-check.sh all` |
| REQ-4.2 | REQ-4 | boundary | the packed file list | it holds every processor type, the iOS framework and the verifier classes, and records the download size | `bash scripts/release/pack-check.sh contents` |
| REQ-4.3 | REQ-4 | invalid | a package missing one library, or holding a core built with the local-origin allowance | the pack check exits 1 | `bash scripts/release/pack-check.sh self-test` |
| REQ-4.4 | REQ-4 | state | the generated React Native CLI app with no extra Maven repository declared | the Android build resolves the verifier | `bash scripts/release/consumer-check.sh cli-android` |
| REQ-4.5 | REQ-4 | failure | a checkout where the core was never built | the library and apps still build and `rustStart` rejects | `bash scripts/rust/stop-check.sh without-core` |
| REQ-5.1 | REQ-5 | happy | the CLI app in Release with minification on, Android | plays and seeks through the core | `bash scripts/acceptance/rust-cells.sh cli-android` |
| REQ-5.2 | REQ-5 | boundary | the Expo app in Release with minification on, Android | plays and seeks through the core | `bash scripts/acceptance/rust-cells.sh expo-android` |
| REQ-5.3 | REQ-5 | invalid | the option off | the cell fails: it does not pass on the JavaScript proxy | `bash scripts/acceptance/rust-cells.sh self-test` |
| REQ-5.4 | REQ-5 | state | both host apps in Release, iOS simulator | each plays and seeks through the core | `bash scripts/release/ios-cells.sh` |
| REQ-5.5 | REQ-5 | failure | the oldest supported system, for which no virtual device is installed | the matrix report says not accepted with that reason | `node scripts/release/report-check.mjs matrix` |
| REQ-6.1 | REQ-6 | happy | a public HTTPS stream on Android | accepted and played | `bash scripts/rust/stop-check.sh cert-android` |
| REQ-6.2 | REQ-6 | boundary | the same on the iOS simulator | accepted | `bash scripts/rust/stop-check.sh cert-ios` |
| REQ-6.3 | REQ-6 | invalid | a self-signed origin | refused on both platforms, recorded in the matrix report | `node scripts/release/report-check.mjs matrix` |
| REQ-6.4 | REQ-6 | state | the matrix report | each observation names stored evidence | `node scripts/release/report-check.mjs matrix` |
| REQ-6.5 | REQ-6 | failure | a real iPhone and Android phone | the report says not accepted: cut at betting | `node scripts/release/report-check.mjs matrix` |
| REQ-7.1 | REQ-7 | happy | the security report | it names who tested, what was tried and every finding | `node scripts/release/report-check.mjs security` |
| REQ-7.2 | REQ-7 | boundary | probes of the running core: secret, private origins, limits, path tricks | each has its command and observed answer | `cargo test --manifest-path rust/Cargo.toml --test security_probe` |
| REQ-7.3 | REQ-7 | invalid | a finding with no disposition | the report check fails | `node scripts/release/report-check.mjs self-test` |
| REQ-7.4 | REQ-7 | state | a finding accepted rather than fixed | it says why, and the Security section names it if a user is exposed | `node scripts/release/report-check.mjs security` |
| REQ-7.5 | REQ-7 | failure | a test by an independent person | the report says not done | `node scripts/release/report-check.mjs security` |
| REQ-8.1 | REQ-8 | happy | the comparison report | time to first byte, JavaScript memory while scrolling, peak memory on 1080p HLS, cache hit rate and start time, option off and on, both platforms | `node scripts/release/report-check.mjs comparison` |
| REQ-8.2 | REQ-8 | boundary | a measurement taken once | each figure states its number of runs, at least three | `node scripts/release/report-check.mjs comparison` |
| REQ-8.3 | REQ-8 | invalid | a missing figure with no reason, or one not labelled virtual-device | the report check fails | `node scripts/release/report-check.mjs self-test` |
| REQ-8.4 | REQ-8 | state | the app measured with the option off and on | the harness shows which server answered each run | `bash scripts/acceptance/rust-compare.sh android` |
| REQ-8.5 | REQ-8 | failure | a figure where the core is worse than the JavaScript proxy | the report names it as not meeting the bar | `node scripts/release/report-check.mjs comparison` |
| REQ-9.1 | REQ-9 | happy | the publish workflow file | on a macOS runner it builds Android and iOS from the tag, runs the pack check, then publishes | `node scripts/release/workflow-check.mjs` |
| REQ-9.2 | REQ-9 | boundary | a manual dry run | everything runs and nothing is published | `node scripts/release/workflow-check.mjs` |
| REQ-9.3 | REQ-9 | invalid | a tag that differs from the package version, or a publish step placed before the pack check | the workflow refuses; the check fails on such a file | `node scripts/release/workflow-check.mjs self-test` |
| REQ-9.4 | REQ-9 | state | the workflow file name | still `publish.yml`, which npm trusts | `node scripts/release/workflow-check.mjs` |
| REQ-9.5 | REQ-9 | failure | the workflow has never run in continuous integration | | n/a: nothing authorises a push or a publish run; REQ-10.6 has the notes say so |
| REQ-10.1 | REQ-10 | happy | `package.json`, `CHANGELOG.md`, `README.md` | version 0.6.0, an entry listing each behaviour change, a Security section matching the secret, private origins and limits | `node scripts/release/report-check.mjs notes` |
| REQ-10.2 | REQ-10 | boundary | the option off | the notes say the JavaScript proxy is unchanged and has no secret | `node scripts/release/report-check.mjs notes` |
| REQ-10.3 | REQ-10 | invalid | a changelog entry whose version differs from `package.json` | the check fails | `node scripts/release/report-check.mjs self-test` |
| REQ-10.4 | REQ-10 | state | an app upgrading with a stored proxy address | the notes say to resolve the address again | `node scripts/release/report-check.mjs notes` |
| REQ-10.5 | REQ-10 | failure | | | n/a: documents have no run-time failure |
| REQ-10.6 | REQ-10 | state | the release notes and README | they say first that by default there is still no authentication and the secret applies only when the core serves (option on, no `urlKeyExtractor`), give the limit values, say total cache size is `cachePolicy`'s job, and that the publish workflow has never run | `node scripts/release/report-check.mjs notes` |
| REQ-11.1 | REQ-11 | happy | `Range: bytes=100-` answered 206 `bytes 100-999/1000` | passed to the player, nothing stored or registered | `yarn jest src/__tests__/open-range.test.ts` |
| REQ-11.2 | REQ-11 | boundary | `bytes=0-` and `bytes=-500`, each answered 206 | not stored under the whole file's name | `yarn jest src/__tests__/open-range.test.ts` |
| REQ-11.3 | REQ-11 | invalid | `bytes=a-b`, `bytes=`, `items=0-9`, `bytes=0-9,20-29`, each answered 206 | not stored when the answer is partial | `yarn jest src/__tests__/open-range.test.ts` |
| REQ-11.4 | REQ-11 | state | a whole copy already cached, then an open range | the cached copy is untouched | `yarn jest src/__tests__/open-range.test.ts` |
| REQ-11.5 | REQ-11 | failure | the origin answers 200 to an open range | stored as the whole file, as before | `yarn jest src/__tests__/open-range.test.ts` |
| REQ-12.1 | REQ-12 | happy | each Rust method with its arguments, iOS app | behaves as before | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-12.2 | REQ-12 | boundary | `rustStart`, `rustServe`, `rustCancel`, `rustSaveTotals` and `rustSecret` each called with no argument, iOS app | the app stays alive; a method that returns a promise rejects or JavaScript gets an error | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-12.3 | REQ-12 | invalid | null and a wrong type for every argument, iOS app | refused, app alive | `bash scripts/acceptance/rust-bad-values.sh ios` |
| REQ-12.4 | REQ-12 | state | the same calls, Android app | alive | `bash scripts/acceptance/rust-bad-values.sh android` |
| REQ-12.5 | REQ-12 | failure | a build without the core | | n/a: covered by REQ-4.5 |

## Flows

| place | affordance | calls | slice |
|---|---|---|---|
| P1 | U1 video player | `reverseProxyURL` with the secret, then the core | S1 |
| P1 | U2 run timing readout | the measurement run of the host app | S1 |
| P4 | U3 install, build and play | autolinking of the packed package | S1 |
| P3 | U4 publish run result | the publish workflow | S2 |
| P5 | U5 security result, comparison table, release notes | the committed reports | S1 |

## Slices

A slice is what one worker builds and what the write fence lets it write. Its checks are those of its
requirements' cases.

| slice | reqs | files | depends_on | entry_call_site |
|---|---|---|---|---|
| S1 | REQ-1, REQ-2, REQ-3, REQ-4, REQ-5, REQ-6, REQ-8, REQ-10, REQ-11, REQ-12 | rust/src/server.rs, rust/src/playlist.rs, rust/src/lib.rs, rust/src/ios.rs, rust/src/android.rs, rust/include/rncv_core.h, rust/tests/secret.rs, ios/CacheVideoHttpProxy.mm, android/src/main/java/com/cachevideo/CacheVideoHttpProxyModule.kt, android/src/main/java/com/cachevideo/RustCore.kt, src/NativeCacheVideoHttpProxy.ts, src/Libs/rustCore.ts, src/ProxyCacheManager.ts, src/Utils/util.ts, src/__mock__/native-cache-video-http-proxy.js, src/__tests__/rust-secret.test.ts, src/__tests__/rust-lifecycle.test.ts, src/__tests__/rust-switch.test.ts, src/__tests__/rust-status.test.ts, src/__tests__/rust-bookkeeping.test.ts, src/__tests__/rust-shared-cache.test.ts, example/src/App.tsx, example-expo/src/App.tsx, example/src/components/SourcePicker.tsx, example-expo/src/components/SourcePicker.tsx, rust/src/origin.rs, rust/src/download.rs, rust/Cargo.toml, rust/Cargo.lock, rust/tests/private_origin.rs, rust/tests/limits.rs, scripts/rust/build.sh, scripts/acceptance/rust-cells.sh, scripts/rust/stop-check.sh, scripts/acceptance/rust-bad-values.sh, rust/src/revocation.rs, rust/tests/origin_tls.rs, src/__tests__/open-range.test.ts, example/src/components/BadValues.ts, package.json, react-native-cache-video.podspec, android/build.gradle, plugin/src/index.ts, plugin/__tests__/plugin.test.ts, example/android/build.gradle, scripts/release/pack-check.sh, scripts/release/consumer-check.sh, src/__tests__/stop-check.test.ts, example/android/app/build.gradle, example/android/app/proguard-rules.pro, example-expo/app.json, android/consumer-rules.pro, scripts/release/ios-cells.sh, scripts/release/report-check.mjs, docs/baseline/rust-release-matrix.md, scripts/acceptance/rust-compare.sh, scripts/origin/fixtures.sh, scripts/origin/server.mjs, example/src/components/Compare.tsx, docs/baseline/rust-release-comparison.md, CHANGELOG.md, README.md, rust/README.md, scripts/release/consumer-app.sh | | `CacheManager.enableBridgeServer` and `lib.rs` where the app's server is made |
| S2 | REQ-9 | .github/workflows/publish.yml, scripts/release/workflow-check.mjs | | the publish workflow |
| S3 | REQ-7 | rust/tests/security_probe.rs, docs/baseline/rust-security-test.md | S1 | n/a: a test and its report |

## Risks

| risk | answer | cut |
|---|---|---|
| RH1: publishing runs on Linux; iOS needs macOS and npm trusts one workflow file | the one job in `publish.yml` moves to a macOS runner and builds both platforms | |
| RH2: package size | `pack-check.sh contents` records the download and unpacked size | |
| RH3: the proxy address changes each start | the secret is a query parameter of the proxy address; the cache key comes from the origin address only | |
| RH4: Expo prebuild may not resolve the verifier component | the package ships the verifier's classes as a local jar, so no repository is declared | |
| RH5: growth into content protection | no encryption and no per-app identity: the secret is the whole of A1 | |
| RH6: a tuning cycle | figures are recorded; a worse one is named, and fixing it is a new pitch | |
| No-gos: encryption, index in Rust, new features, a binding generator | not built | |
| The JavaScript proxy gets no secret: by default, and with `rustPlayback` on and a `urlKeyExtractor` | README and notes say so first; the ship report lists R0 for that proxy as open; the maintainer confirms before publishing | R0 for the JavaScript proxy |
| The test origin is local, which the core now refuses | a Cargo feature allows local origins in check builds only; the pack check refuses a core built with it | |
| A consumer app has to be made | a script makes one CLI and one Expo app outside the repository and installs the packed file; a cell that cannot run is reported not accepted | |
| The oldest supported systems have no virtual device here | reported not accepted; nothing is downloaded | R2 oldest-system cells |
| The publish workflow is not run: nothing authorises a push or a publish run | the file is checked, and the same build and pack-check commands run locally; its first run is open | a run in continuous integration |
| Figures on virtual devices do not show phone performance | labelled virtual-device; Rust playback stays opt-in | phone figures |
| The security test is by an agent | the report says an independent person has not tested | a test by a person |
| Debug-only checks of a real network that blocks plain HTTP | recorded as an open item in the security report | |
| The security test has to be written by another worker than the code | its slice waits for the build slice, which is why it is separate | |
| The revocation-list address comes from the origin's certificate and is fetched with no private-address check | the security test probes it | |
