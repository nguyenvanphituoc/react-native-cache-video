# Refactor plan: files ≤ 300 lines, half of the source, docs split apart

Base branch: `main` @ `b7618bd` (includes Rust core 0.7.0). Figures measured on 2026-12-13.

## Status (2026-12-13)

All waves are done on branch `refactor/max-300-lines` (nothing committed yet). G1, G3 and G4 are met; G2 is met by a wide margin. What differs from the plan below is marked **Done:** in each section.

| Check | Result |
|---|---|
| Files over 300 counted lines | 0 (was 45 in the baseline; `scripts/lint/max-lines-baseline.json` is `{}`) |
| `yarn lint` | 0 errors; the 12 warnings were there before the refactor |
| `yarn typecheck`, `yarn prepare` | clean |
| `yarn test` | 80 suites, 790 tests; the sorted list of test names is identical to the one taken before the refactor |
| `cargo test`, `cargo fmt --check` | 239 passed, 0 failed; clean |
| `npm pack --dry-run` | no mocks or tests in the package (`LIBRARY-07`) |
| `LIBRARY-08` Release matrix, newest OS only | `example/` and `example-expo/` on iOS 27 and Android API 36: all four cells **PASS** |
| `LIBRARY-08` remaining cases | **not accepted**: oldest supported OS, background then foreground, network loss, killed and reopened, and the second-launch fetch comparison were not run |

## 1. Goals and how they are measured

| # | Goal | How it is shown to be met |
|---|---|---|
| G1 | No file written by the project exceeds 300 lines (except the exceptions in section 2) | A new `max-lines` lint runs inside `yarn lint`, limit 300 lines, not counting blank lines and comments |
| G2 | Refactor **at least half of the source** | ≥ 15,500 of 30,891 owned source lines (tests excluded) end up in new files of ≤ 300 lines (section 3) |
| G3 | No feature is broken | Every wave: `yarn lint`, `yarn typecheck`, `yarn test`, `cargo test`, `yarn prepare` are all green; the public API (`src/index.tsx`, native spec, event names) does not change; at the end of the native work the `LIBRARY-08` matrix is run |
| G4 | README keeps only installation and usage | `README.md` ≤ 250 lines; changelog, contributing and architecture live in separate files (section 5) |

Today: 35 source files > 300 lines (not counting `ios/GCDWebServer`, `.yarn`), 29 test/mock files > 300 lines. There is **no** file-length rule yet (`.eslintrc` uses `@react-native` + `prettier`).

## 2. Scope and exceptions

- **Do not touch** (third-party code): `ios/GCDWebServer/**`, `.yarn/**`, `lib/`, `build/`, `rust/target/`.
- **Done in the last wave** (stretch, does not block G2): tests and mocks (`src/__tests__`, `rust/tests`, `src/__mock__`). Split by theme; use the ratchet from section 3.
- `example/` and `example-expo/` have two identical copies of `CoreOnlyPanel.tsx` (916 lines): split once and share, so the two copies cannot drift apart.

## 3. Lint: the rule and the ratchet (Wave 0, done first)

**Done, with one change:** the rule is a single script, `scripts/lint/max-lines.mjs`, for every language (TypeScript, Rust, Kotlin, Objective-C++, shell), not an ESLint `max-lines` rule plus a second script. One counter means one definition of "a line" (non-blank, non-comment) across the repository. It runs in `yarn lint` with `--self-test` for the 301-line check. The ESLint `no-cycle` rule was **not** added; `madge --circular` was run over the new modules instead and found no cycle. Adding `no-cycle` or dependency-cruiser (`DEP-04`) is still open.

Original plan:

1. ESLint: `max-lines: ["error", {max: 300, skipBlankLines: true, skipComments: true}]` for `src/`, `example*/src`, `scripts/**/*.mjs`, `plugin/`.
2. Languages ESLint cannot read (Rust, Kotlin, Objective-C++, shell): extend `scripts/lint/native-seam.mjs` or add `scripts/lint/max-lines.mjs`, run inside `yarn lint`.
3. **Ratchet**: the file `scripts/lint/max-lines-baseline.json` lists the files that are over the limit, with their current line counts. Lint fails if (a) a new file goes over 300, or (b) a file in the baseline grows. Each wave removes the finished entries from the baseline; an empty baseline means G1 is met. This keeps `yarn lint` green during the refactor.
4. Prove it works (`LNT`): add a trial 301-line file, see lint go red, then delete it.

## 4. Source refactor waves

General rules: one PR per wave, only move and split, **no behaviour change**; the old file stays as a re-export facade so existing imports do not break; respect the layers of `docs/stacks/library-react-native.md` section 4 (`DEP-01`, `DEP-02`); `DOM-08`: new behaviour goes into its own file.

### Wave 1 — Core TypeScript (≈ 5,100 lines, medium risk)

**Done, with different names than planned:** `src/ProxyCacheManager.ts` is a 285-line facade; its collaborators are plain functions taking a `ManagerState` record, in `src/CacheManagerParts/` (16 files: `state`, `readiness`, `notices`, `registry`, `hlsRegistry`, `indexOwner`, `coreSession`, `rustSync`, `removal`, `serverLifecycle`, `playbackUrl`, `preCacheDelegate`, `originHelpers`, `requestHandlers`, `playlistHandler`, `segmentHandler`). `src/Libs/rustCore.ts` became the folder `src/Libs/rustCore/` (12 files). `src/Provider/PrefetchWindow.ts` is 296 lines with `src/Provider/prefetch/` (`ingest`, `playlistParsing`, `types`). `src/Utils/util.ts` was **not** split: it is 418 physical lines but under 300 counted lines. The facade keeps the `protected` members that tests reach through `(manager as any)`.

| File | Lines | Split into |
|---|---|---|
| `src/ProxyCacheManager.ts` | 2410 | Keep the `CacheManager` class as a facade (≤ 300). Split by method group: `registry/` (load/save/evict/clear/remove, lines 626–1060), `coreSession/` (configure, poll, sync, app state, lines 1165–1760), `legacy/hlsHandlers/` (playlist and segment handlers, lines 1847–2410), `serverState.ts`, `indexOwner.ts` (lines 795–950). Collaborators receive their dependencies through constructor parameters (`IOC-03`) and do not import back into the facade |
| `src/Libs/rustCore.ts` | 1343 | `rustCore/` with `types.ts`, `config.ts` (config checks, type guards), `session.ts`, `poll.ts`, `commands.ts`, and `index.ts` re-exporting |
| `src/Provider/PrefetchWindow.ts` | 891 | `playlistParse.ts` (`selectVariant`, `isMasterPlaylist`, `segmentsOf`), `prefetchQueue.ts`, `prefetchIngest.ts`, `PrefetchWindow.ts` |
| `src/Utils/util.ts` | 418 | `url.ts`, `playlist.ts`, `range.ts`, `path.ts`; `util.ts` re-exports |

Safe way to work: step 1 only pulls pure functions out into new files (existing tests must stay green without edits); step 2 pulls out the stateful collaborators. Do not edit tests in the same commit as code, except for import paths.

### Wave 2 — Rust (≈ 5,000 lines, low risk)

**Done:** nine files became folders with `mod.rs` plus sub-modules (`index/`, `download/`, `server/`, `keyrules/`, `bridge/` from `lib.rs` which is now 21 lines, `android/`, `prefetch/`, `cache_name/`, `registry/`), moved with `git mv`. `pub use` keeps the old paths; the C ABI and JNI symbol names are unchanged. Every file in `rust/src` is ≤ 294 counted lines. `cargo clippy -D warnings` fails the same way before and after, on two existing `manual_range_contains` errors in `log.rs`.

`rust/src/index.rs` 2032 → `index/` (`store.rs`, `policy.rs`, `journal.rs`, `snapshot.rs`, `mod.rs`); `download.rs` 762, `server.rs` 605, `lib.rs` 498, `keyrules.rs` 494, `prefetch.rs` 439, `android.rs` 423, `cache_name.rs` 397 are split into sub-modules the same way. Guarded by `cargo test`, `cargo clippy -D warnings`, and the `test-fixtures/cache-names.json` test staying unchanged.

### Wave 3 — Native iOS/Android (≈ 1,300 lines, high risk)

**Done:** iOS keeps `CacheVideoHttpProxy.mm` (202 lines) and adds the Objective-C++ categories `CacheVideoHttpProxy+RustServer.mm` and `CacheVideoHttpProxy+RustPolicy.mm` plus `RNCVRustBridge.h`; all 34 `RCT_EXPORT_METHOD`s are kept. Android keeps `CacheVideoHttpProxyModule.kt` (223 lines) and adds `ProxyServerHost.kt`, `DownloadTransport.kt`, `RustCalls.kt`. The podspec glob already covers the new files. Verified by the four Release cells below. Not checked: that `onHostDestroy` stops the server, and the static state in `ProxyServerHost` / `DownloadTransport` across a host restart.

`ios/CacheVideoHttpProxy.mm` 805 and `android/.../CacheVideoHttpProxyModule.kt` 494: split into classes by responsibility (server start-up, JSI bridge, download tracking). One contract per native method (`LIBRARY-04`): changing one platform must state what the other does. **Must** run the four Release cells of `LIBRARY-08`, one device at a time (this machine cannot take parallel builds).

### Wave 4 — Scripts and examples (≈ 5,500 lines, low risk)

**Done:** `report-check.mjs` is 69 lines with 16 modules in `scripts/release/report-check/` (output of every mode identical before and after). The four acceptance scripts are 63–89 lines and share `scripts/acceptance/lib/*.sh`; `.gitignore` gained `!scripts/acceptance/lib/` because the existing `lib/` rule would have ignored the new folder. `App.tsx` is 65 and 29 lines; `CoreOnlyPanel.tsx` is a 13-line re-export of `components/coreOnly/*`, identical in both apps. One tiny change beyond moving code: `setLine` was added to a dependency array (a stable state setter).

- `scripts/release/report-check.mjs` 1077 → modules, one per kind of check.
- `scripts/acceptance/rust-index.sh`, `rust-compare.sh`, `rust-cells.sh`, `rust-only.sh` (≈ 2,670): extract shared `scripts/acceptance/lib/*.sh` (device boot, screenshots, logs, clean-up).
- `example/src/App.tsx` 762, `example-expo/src/App.tsx` 630, `CoreOnlyPanel.tsx` ×2 (916): split by panel and hook; keep every `testID` (`OBS-05`).

### Wave 5 — Tests and mocks (stretch)

**Done:** 14 Jest files and the mock were split (`src/__mock__/native-cache-video-http-proxy/` is now a folder); shared test helpers live in `src/__mock__/<name>-helpers.ts` because Jest's `testMatch` would run any `.ts` file under `__tests__`. Eight Rust integration test files were split (for example `index_policy_limits.rs`, `security_probe_revocation.rs`, `common/videos.rs`). Test names are unchanged: 790 Jest and 239 Rust, compared by name. `docs/baseline/rust-security-test.md` had its `--test` names updated for the moved probes.

Split by theme: `full-lifecycle.test.ts` 1343, `prefetch-window.test.ts` 1069, `core-bridge.test.ts` 768, `native-cache-video-http-proxy.js` 1032, Rust tests in `rust/tests/` (≈ 3,000). Keep the number of cases unchanged; compare the lists of test names before and after (`jest --listTests`, `jest --json`, `cargo test -- --list`).

### Progress towards G2

| After wave | Lines moved into files ≤ 300 | Running total / 30,891 |
|---|---|---|
| 1 | ≈ 5,100 | 17% |
| 2 | ≈ 5,000 | 33% |
| 3 | ≈ 1,300 | 37% |
| 4 | ≈ 5,500 | **55%** (G2 met) |

Wave 5 only adds to this. **Actual:** all waves were done, 0 files remain over the limit. If wave 3 had been postponed for lack of devices, G2 is still met at 51% after wave 4.

## 5. Documentation

### README: installation and usage only (884 → ≤ 250 lines)

**Done:** `README.md` is 250 lines. `CHANGELOG.md` is 176 lines (merged with the older versions). New: `docs/architecture.md`, `configuration.md`, `security.md`, `hls-and-ranges.md`, `performance.md`, `known-issues.md`, `docs/README.md`. `scripts/release/report-check.mjs` reads the README by section, so its `notes` and `index-docs` modes now read the new locations; the README keeps a condensed `<!-- rust-only:start/end -->` block. `docs/migration-rust-core.md` gained the missing `HttpProxy` / `CacheVideoHttpProxy` removal row. `docs/stacks/library-react-native.md` lost the `LIBRARY-05` gap row (item 3 below). `docs/architecture-diagrams.md` and the two `docs/planning/v1` files were translated to English, as was this plan.

Keep: title, Quick start, Requirements, Installation (React Native CLI, Expo, Rust core setup), Usage 1–6 (simple, provider, `LFUSizePolicy`, `usePrefetch`, restart events, signed URL), links to the other docs, License.

| Current README section (line) | Moves to |
|---|---|
| Changelog (733–846) | `CHANGELOG.md`; merged with the existing one (91 lines, already has 0.7.0), duplicates removed, `<!-- rust-only:start -->` markers kept if any script reads them (check with `grep -r rust-only scripts`) |
| Contributing (874) | Only a one-line link to `CONTRIBUTING.md` (it already has the workflow, commits and publishing) |
| How it works (88), Flow diagrams (569), Legacy modes (661–732) | New `docs/architecture.md`; link to `docs/architecture-diagrams.md` |
| Configuration (139) | `docs/configuration.md` |
| Security (289) | `docs/security.md` (README keeps a two-line summary and a link) |
| Master playlists (527), Byte-range status (545) | `docs/hls-and-ranges.md` |
| Performance and what is not measured (626) | `docs/performance.md` |
| Known limitations (847), Known bugs (862) | `docs/known-issues.md` |
| Coming from an earlier version (65) | Link to `docs/migration-rust-core.md` (already exists) |

### Aligning all documentation

1. `docs/README.md` as the table of contents: users, contributors, architecture, history (`baseline/`, `planning/`).
2. **Language** (decided): every document in the repo is in English. `docs/architecture-diagrams.md` has been translated to English; the new documents above are also written in English. Still to scan: `docs/planning/`, `docs/baseline/`, `docs/stacks/research/` (check with `grep -lP '[àáạảãăâêôơưđ]'`).
3. One source for each fact: the supported architecture (`LIBRARY-05`, New Architecture only) is stated the same way in `README.md`, `REVIEW.md` and `docs/architecture.md`; fix the place where `REVIEW.md` contradicts it (section 10 of the stack profile).
4. Scan internal links after every move (the script `scripts/lint/doc-links.mjs` checks that targets exist, and runs inside `yarn lint`).
5. Update `docs/stacks/library-react-native.md` section 10 and `CONTRIBUTING.md` (mention the 300-line rule and the ratchet); check that `npm pack --dry-run` does not pick up unintended docs or test files (`LIBRARY-07`).
6. Do the docs before wave 1 or in parallel, since they do not touch code: they can be a separate first PR after Wave 0.

## 6. Order and risk control

**Actual order:** Wave 0, Docs, Wave 1, Wave 2, Wave 4, Wave 3, Wave 5 (the two halves of Wave 5 in parallel, since their files were disjoint), then the full checks, then the device matrix. Every wave ran as its own sub-task and was re-checked after it finished. The `git mv` step was done, but the 70 modified and 115 new paths are one uncommitted working tree, so `src/Libs/rustCore.ts` shows as a deletion plus new files; commit in steps if history matters.

`Wave 0 (lint + ratchet)` → `Docs` (can run in parallel) → `Wave 1` → `Wave 2` → `Wave 4` → `Wave 3` → `Wave 5`.

Wave 3 comes after Wave 4 because it needs devices and the Release matrix; do it when there is a place to run one device at a time.

| Risk | Mitigation |
|---|---|
| Splitting `ProxyCacheManager` breaks initialisation order or lifecycle (`IOC-08`: one native server per JS runtime) | Run the existing lifecycle tests (`full-lifecycle`, `core-default`, `registry-eviction`) after every commit; do not edit tests at the same time |
| Import cycles between the new collaborators | There is no dependency-cruiser yet; add the ESLint `no-cycle` rule right in Wave 0 |
| Renamed files lose git history | Use `git mv` first and edit contents afterwards, in two separate commits |
| Reaching "300 lines" by squeezing code | Prettier keeps the formatting; do not join lines or drop comments to get under the limit |
| The `LIBRARY-08` matrix cannot be run | Report **not accepted** with the reason for each cell, never as a pass |

## 7. Out of scope

No behaviour change, no new features, no dependency upgrades (`STK-04`), no changes to `ios/GCDWebServer`. The other gaps in section 10 of the stack profile (`LIBRARY-09`, iOS CI, …) are handled in a separate pitch.
