# Research notes — React Native library

- Research date: 2026-12-07
- Profile: [../library-react-native.md](../library-react-native.md)
- Machine: macOS, Xcode 27.2, iOS 27.0 simulator runtime only, one Android emulator (API 36),
  adb, Maestro, JDK 17. Not installed in the project: dependency-cruiser, API Extractor.

## 1. Verification table

| Command / API / option | Used for | Label | Source |
|---|---|---|---|
| `yarn lint`, `typecheck`, `test`, `prepare` | LNT, TST | run on machine | |
| `eslint --max-warnings`, `-f` | LNT-05, VER-05 | run on machine (help) | |
| `jest --json --outputFile` | VER-05 | run on machine (help) | |
| `bob build` | LIBRARY-01 | run on machine | |
| `npm pack --dry-run` | LIBRARY-07 | run on machine | |
| `yarn expo prebuild --platform` | VER-06 | run on machine | |
| `./gradlew assembleRelease` | VER-06 | run on machine | |
| `xcodebuild … -configuration Release -sdk iphonesimulator` | VER-06 | run on machine | |
| `adb install`, `shell monkey`, `exec-out screencap`, `logcat -c/-d`, `emu kill` | VER-MOB-02 | run on machine | |
| `simctl install/launch/io/spawn log show/get_app_container/uninstall` | VER-MOB-02 | run on machine | |
| `adb shell pm clear` | VER-MOB-02 reset | unverified | |
| background, network loss, kill and reopen commands | VER-MOB-05 | unverified | |
| `pod --version`, `java -version` in `doctor` | doctor | `java` run; `pod` unverified | |
| dependency-cruiser `--init`, `--config`, `-T json`, `forbidden` rules, `circular` | DEP-04 | read in official docs | [cli](https://github.com/sverweij/dependency-cruiser/blob/main/doc/cli.md), [rules](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md) |
| `api-extractor init`, `run --local` | LIBRARY-01 | read in official docs | [invoking](https://api-extractor.com/pages/setup/invoking/), [report](https://api-extractor.com/pages/setup/configure_api_report/) |
| that a changed API report fails a non-local run | LIBRARY-01 | unverified (docs do not say it directly) | |
| `codegenConfig` fields | COM-05 exception | read in official docs | [codegen](https://reactnative.dev/docs/the-new-architecture/using-codegen) |
| Android blocks cleartext by default; per-domain permission | LIBRARY-06 | read in official docs, and seen on machine | [security config](https://developer.android.com/privacy-and-security/security-config) |
| app without scene life cycle crashes at launch on this iOS | VER-MOB-05 | run on machine (crash reports); Apple page not readable | |
| `no-restricted-globals`, `no-restricted-properties`, `no-explicit-any` as configured here | IOC-07, DOM-05 | unverified | |

## 2. Options considered

| Task | Chosen | Rejected | Reason |
|---|---|---|---|
| Boundaries | dependency-cruiser | ESLint `no-restricted-imports` | cannot find cycles |
| Public interface | API Extractor | comparing export names in a test | misses type changes |
| Input checking | type guards | Zod | adds a runtime dependency for consumers |
| Test layout | `src/__tests__/` | next to code | matches the package exclusion list |

## 3. Choices decided by the agent

- dependency-cruiser and API Extractor as the two new tools.
- The `LIBRARY` rules and their MUST level (`LIBRARY-09` was requested by the user).
- Layers assigned to existing folders; nothing moved.
- Local fixed playlist instead of public streams; both apps re-render the provider.

## 4. Questions with no solution yet

- Oldest-system checks: no older iOS runtime or Android image is installed.
- Reading the app cache on an Android Release build (`run-as` is refused).
- Running device checks in continuous integration (cost and runner choice).
- Test report format for iOS and Android device checks.

## 5. Contradictions between sources

- `REVIEW.md` asks reviewers to protect old and new architecture; `README.md` says New Architecture
  only; `src/Libs/httpProxy.ts` still falls back to `NativeModules`.

## 6. Proposed changes to PRINCIPLES.md

- Add "library" as a stack role, with the `LIBRARY` group.

## 7. Host app setup (one root `node_modules`)

| Fact | Label | Source |
|---|---|---|
| `nmHoistingLimits: workspaces` stops packages being hoisted past their workspace; the default hoists | read in official docs | [yarnrc](https://yarnpkg.com/configuration/yarnrc) |
| Expo SDK 52 and later configures Metro for monorepos; manual resolver settings should be removed | read in official docs | [monorepos](https://docs.expo.dev/guides/monorepos/) |
| Duplicate `react-native` versions in one monorepo are not supported; hardcoded native paths can break | read in official docs | same |
| Today the `example/` bundle takes `buffer`, `base64-js`, `ieee754`, `@babel/runtime` from the root and the rest from its own folder; `example-expo/` takes nothing from the root | run on machine (Release source maps) | |
| Scratch copy, aligned versions, no `nmHoistingLimits`: one `react-native` at the root, nothing in `example/node_modules`, some Expo packages still nested in `example-expo/` | run on machine (install only, no build) | |
| Builds, Metro and tests under the hoisted layout | unverified | |
| `react-native-builder-bob/metro-config` points peer dependencies at the app's `node_modules` (`extraNodeModules`) and tries to block the root copies with `blacklistRE` | run on machine (helper source) | |
| This Metro version marks `blacklistRE` deprecated and the loaded `blockList` has no root entry; the Release bundle still took peers from the app, reason not established | run on machine (`loadConfig`) | |
