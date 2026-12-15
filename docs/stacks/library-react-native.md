# Stack profile — Library: React Native native module

Maps the rules in `PRINCIPLES.md` (skill `architecture-principles`, folder `references/`) to concrete
tooling for a React Native library that ships TypeScript, iOS and Android code, and serves both
React Native CLI and Expo apps.

When this file conflicts with `PRINCIPLES.md`, `PRINCIPLES.md` wins — except for the items under
"Exceptions". Research notes: [research/react-native-library.md](research/react-native-library.md).

**Status:** no codebase has been built from this profile. Rows marked *to build* do not exist yet.

## 0. What the rule codes mean

| Code | Full name | Applies here |
|---|---|---|
| `DEP` | Dependency direction between layers | yes |
| `STR` | Folder structure | partly |
| `COM` | Communication between parts | partly |
| `IOC` | Interfaces, inversion of control, dependency injection | yes |
| `DOM` | Domain and business logic | yes |
| `STK` | Choice of stack | yes |
| `LNT` | Automated code quality (lint, format, type check) | yes |
| `TST` | Tests that live in the code | yes |
| `ENV` | Environment and configuration | partly |
| `OBS` | Observability: logs and ready signals | yes |
| `VER` | Verification (acceptance) of what was built | yes |
| `VER-MOB` | Verification on mobile devices | yes |
| `AGT` | Order of work for an agent | per-change loop only |
| `LIBRARY` | Rules specific to a published library (new in this profile, section 6) | yes |
| `API` | Backend web interface contract | no |
| `UI`, `VER-UI` | Screen components and visual verification | no: the library has no screens |
| `VER-BE`, `VER-WEB` | Backend and web verification | no |

## 1. Role and scope

- Role: a published package consumed by other apps.
- Published to consumers: the public TypeScript exports, the native module specification, the event
  names, and the Expo config plugin.
- Host apps used only for verification: `example/` (React Native CLI) and `example-expo/` (Expo).

## 2. Version policy

This file does not specify versions. They are pinned in:

- Node: `.nvmrc`
- package manager: the `packageManager` field of the root `package.json`
- libraries: `yarn.lock`
- minimum iOS: the `.podspec`; minimum Android: the Gradle properties of the library

Check external tool syntax with the tool's help command before first use.

## 3. Chosen tools

| Task | Tool | State |
|---|---|---|
| Language | TypeScript `strict`; Kotlin; Objective-C++ | present |
| Package manager | Yarn with workspaces | present |
| Library build | react-native-builder-bob | present |
| Expo integration | Expo config plugin in `plugin/` | present |
| Input checking | hand-written type guards (no runtime schema library) | present |
| Dependency injection | constructor parameters with defaults | partly |
| Formatter | Prettier | present |
| Linter | ESLint | present |
| Layer boundaries and import cycles | dependency-cruiser | *to build* |
| Public API report | API Extractor | *to build* |
| Git hooks and commit messages | Lefthook, commitlint | present |
| Tests | Jest with manual mocks | present |
| Device verification | `xcrun simctl`, `adb`, shell scripts | partly: `scripts/acceptance/` holds the scripts (`release-cells.sh`, `local/android.sh`, `rust-*.sh`) |

Why (`STK-03`, selection criteria): keep the tools the repository already uses; add a tool only where
a MUST rule has no automatic check today. A library must not push extra runtime dependencies onto its
consumers, so there is no schema library and no dependency injection container.

## 4. Layers on the existing folders (`STR-02`, `STR-03`)

No folder is moved. Layers are assigned to what exists:

| Layer | Folders and files |
|---|---|
| Core (domain) | `src/Utils/`, `src/types/`, `src/user-defined-guard/` |
| Application | `src/ProxyCacheManager.ts`, `src/CacheManagerParts/`, `src/Provider/` |
| Infrastructure | `src/Libs/` (including `src/Libs/rustCore/`), `src/NativeCacheVideoHttpProxy.ts`, `ios/`, `android/`, `rust/` |
| Presentation (React interface) | `src/Hooks/`, `src/index.tsx` |
| Composition root | `CacheManagerProvider` and the `CacheManager` constructor |

## 5. Rule → implementation

### Dependencies and communication

- `DEP-01` (dependencies point inward), `DEP-02` (presentation and infrastructure never import each
  other), `DEP-04` (enforced by tool), `COM-02` (no import cycles) → dependency-cruiser `forbidden`
  rules, run inside `lint`:
  1. core imports only core
  2. `src/Libs/` imports nothing from `Provider/`, `Hooks/` or `ProxyCacheManager`
  3. `src/Provider/` and `ProxyCacheManager` import nothing from `Hooks/`
  4. no circular imports
  Prove it works by adding a forbidden import and seeing `lint` fail.
- `DEP-03` (core free of frameworks) → core does not import `react`, `react-native` or native libraries.
- `DEP-05` (plain data across boundaries) → native objects stay inside
  `src/Libs/`.
- `DEP-06` (one public entry point) → consumers import only from the package root.
- `COM-03` (events named for what happened) → event names are public API (`LIBRARY-01`).

### Interfaces and dependency injection

- `IOC-01` (the consumer owns the interface), `IOC-02` (interfaces describe behaviour) → interfaces for
  session, storage and server are declared for the application layer, named for behaviour.
- `IOC-03` (no hidden construction, no global singletons), `IOC-04` (one composition root),
  `IOC-05` (factories) → dependencies arrive through constructor parameters. No `new` of a stateful
  object in a render path or at module import. A React ref that holds a manager is initialised lazily.
- `IOC-06` (hand-written wiring first) → no container.
- `IOC-07` (time, randomness and logging are injected) → `no-restricted-globals` and
  `no-restricted-properties` on core and application.
- `IOC-08` (declare lifetimes) → one native server per JavaScript runtime; its owner starts and stops
  it, and constructing a second manager must not stop a running server.
- `IOC-09` (a fake for every interface) → `src/__mock__/`.

### Domain

- `DOM-01` (business rules in core or application) → cache key, eviction and verified-write rules
  never live in hooks.
- `DOM-02` (parse at the boundary) → origin responses, playlist text, native results and consumer
  options are checked where they enter.
- `DOM-04` (own types for business concepts) → branded types for cache key, origin URL and proxied URL.
- `DOM-05` (strictest type mode, no `any`) → `strict`, `noUncheckedIndexedAccess`;
  `@typescript-eslint/no-explicit-any` as an error outside `src/Libs/`.
- `DOM-06` (errors are typed values) → each failure has a stable code that consumers can branch on.
- `DOM-07` (separate models) → on-disk registry format, in-memory entry and public type are mapped
  explicitly.
- `DOM-08` (one use case per intent), `DOM-09` (units and time) → new behaviour goes into its own file,
  not into `ProxyCacheManager`; sizes are bytes, durations are milliseconds.

### Tests

- `TST-01` (core without mocks), `TST-02` (application with fakes) → Jest in `src/__tests__/`.
- `TST-03` (adapters against the real thing) → see Exceptions.
- `TST-04` (public interface tests) → hooks and the provider are tested, including a re-render.
- `STR-04` (tests next to code) → kept in `src/__tests__/` so the package exclusion list covers them.

### Code quality

- `LNT-01` (formatter, linter, type check separate) → target: Prettier runs as its own step, not as an
  ESLint rule.
- `LNT-02` (configuration at the root) → one file per tool at the root.
- `LNT-03` (git hooks) → Lefthook `pre-commit` formats and lints staged files; `commit-msg` runs commitlint.
- `LNT-04` (continuous integration blocks merge, runs the same commands) → library checks plus the four
  host builds of `LIBRARY-08`.
- `LNT-05` (editor configuration, warnings are errors) → `.editorconfig`; `eslint --max-warnings 0`.
- `LNT-06` (extra checks) → import cycles by dependency-cruiser.

### Commands (`ENV-05`, one command per task)

| Command | What it does | State |
|---|---|---|
| `yarn dev` | starts Metro for a host app | *to build* (`yarn example start` today) |
| `yarn lint` | ESLint, later also dependency-cruiser | present |
| `yarn format` | Prettier | *to build* |
| `yarn typecheck` | `tsc` for the library **and** for `example-expo/` | library only today |
| `yarn test` | Jest | present |
| `yarn build` | library, types and config plugin | present as `yarn prepare` |
| `yarn doctor` | checks the tools in section 8 | *to build* |
| `yarn accept:reset` / `accept:run` / `accept:report` | section 8 | *to build* as yarn commands; the scripts they would wrap are in `scripts/acceptance/` |

### Environment, observability, stack

- `ENV-01` (pinned versions), `ENV-02` (local installs, strict lockfile) → section 2;
  `yarn install --immutable` in continuous integration. Committed `Podfile.lock` matches the package.
- `ENV-03` (configuration parsed once), `ENV-04` (example of every setting) → the library reads no
  environment variables; options are typed constructor and provider parameters, documented in `README.md`.
- `ENV-06` (hot reload) → Metro in the host apps resolves the library source.
- `STK-01` (a stack profile exists) → this file. `STK-02` (the framework stays at the edge) → React only
  in presentation. `STK-04` (major upgrades are separate changes) → one change per upgrade.
- `OBS-01` (structured logs) → a logger interface, silent by default; in verification builds each event
  is one line `APPLOG {"ts","level","event","module","requestId"}`.
- `OBS-02` (request identifier everywhere) → the native server's request identifier is in every log
  line of that request.
- `OBS-03` (log start, success, failure) → server start, request served, download, eviction. No signed
  query strings in logs.
- `OBS-04` (ready signal) → the server state `ready` with its port. It must reflect the native server.
- `OBS-05` (stable identifiers) → host app elements that checks read have a `testID`.
- `OBS-06` (shortcuts to a state) → each host app can start directly in the single video or list demo.

## 6. Library rules (new group)

- **`LIBRARY-01` Public interface changes are visible (MUST).** Exports, native module specification and
  event names are recorded in a committed API Extractor report; a change without an updated report fails.
- **`LIBRARY-02` Version numbers tell the truth (MUST).** A breaking change is released as a breaking
  version and listed in `README.md`.
- **`LIBRARY-03` The host owns shared packages (MUST).** `react`, `react-native` and native libraries
  are peer dependencies.
- **`LIBRARY-04` iOS and Android behave the same (MUST).** One written contract per native method; a
  change to one platform states what the other does.
- **`LIBRARY-05` Supported architecture is stated once (MUST).** New Architecture only, said the same way
  in `README.md`, `REVIEW.md` and the code.
- **`LIBRARY-06` Every installation path is documented and used (MUST).** React Native CLI steps and the
  Expo config plugin give the same permissions, including in Release builds. Each host app does only
  what the documentation tells a consumer to do.
- **`LIBRARY-07` The package holds only what consumers need (MUST).** `npm pack --dry-run` lists no
  tests and no mocks.
- **`LIBRARY-08` Both host apps, both platforms (MUST).** No change is done until `example/` and
  `example-expo/` pass on iOS and on Android. The full rule is in section 8.
- **`LIBRARY-09` One root `node_modules` (MUST).** The library and both host apps resolve shared
  packages from the root `node_modules`, so there is exactly one copy of `react`, `react-native` and
  each native library. Setup is in section 8.

## 7. Designing for verification

- Both host apps show the server state on screen and pass `devMode` explicitly.
- Both re-render the provider at least once after start, so lifecycle defects cannot hide in one app.
- The video comes from a fixed local playlist, not a public stream (*to build*).

## 8. Verification (`VER`, `VER-MOB`)

### Mandatory rule (`LIBRARY-08`)

A change is **not done** until it has been verified on both host apps, on iOS and on Android:

| | iOS | Android |
|---|---|---|
| `example/` (React Native CLI) | required | required |
| `example-expo/` (Expo prebuild) | required | required |

One app passing says nothing about the other: they differ in native setup (the Expo config plugin)
and in how the provider is rendered.

Order of a run — each step must pass before the next:

1. `yarn install --immutable` at the root, then the single-copy check below.
2. `yarn lint`, `yarn typecheck`, `yarn test`, `yarn prepare`.
3. Release builds of both apps for both platforms. A Debug build is never evidence: it grants
   cleartext traffic and hides real failures.
4. Install, launch, observe for at least 30 seconds and check the three channels below.
5. Report all four cells. A cell that could not be run is **not accepted**, with the reason — never a
   pass.

Continuous integration does not enforce this yet; until it does, the rule is checked by hand.

### Host app setup: one root `node_modules` (`LIBRARY-09`)

**Read each app's `metro.config.js` first.** The React Native Metro configuration decides which
`node_modules` the JavaScript bundle really uses; `.yarnrc.yml` only decides where packages are
installed. Check `watchFolders`, `extraNodeModules`, `nodeModulesPaths`, `blockList` and any helper
the file calls (open the helper's source). Native code is separate: see `react-native.config.js`,
Gradle settings and the Podfile.

Today:

| App | Metro configuration | Effect |
|---|---|---|
| `example/` | `react-native-builder-bob/metro-config` helper | watches the root; points the library's peer dependencies at `example/node_modules` |
| `example-expo/` | hand-written on `expo/metro-config` | looks in the app, then the root; no walk up the folders; `react` and `react-native` from the app |

Target setup:

- `.yarnrc.yml`: `nodeLinker: node-modules` and **no** `nmHoistingLimits`.
- The root and both apps declare the **same** versions of `react`, `react-native`, `@react-native/*`
  and `@types/react`. The Expo release in use decides these versions. Duplicate `react-native` copies
  in one repository are not supported by Expo.
- Root Expo packages (for the config plugin) are on the same Expo release as `example-expo/`;
  otherwise Expo packages are installed a second time inside the app.
- Native build files never assume where a package sits. Gradle, the Podfile and the Xcode build
  phases locate `react-native` with Node `require.resolve('react-native/package.json')`.
- Expo app: use `expo/metro-config` as it is; remove `watchFolders`, `nodeModulesPaths`,
  `extraNodeModules` and `disableHierarchicalLookup`.
- React Native CLI app: `@react-native/metro-config` with `watchFolders` set to the root, and the
  source alias. The `react-native-builder-bob/metro-config` helper assumes each app has its own
  copies, so it is removed.
- The library itself is linked by `react-native.config.js` (native) and by the source alias or
  TypeScript path (JavaScript).

Single-copy check — each must list one version only:

```bash
yarn why react-native
```

```bash
yarn why react
```

**State:** not applied. See section 10.
On a scratch copy, aligned versions without `nmHoistingLimits` installed with one `react-native`
copy at the root. No app has been built that way yet.

### Tool check — `yarn doctor`

`node --version`, `xcodebuild -version`, `xcrun simctl help`, `adb version`, `pod --version`,
`java -version`. A missing tool stops the run; no platform is skipped silently.

### Artifacts (`VER-06`, verify what was built; `VER-MOB-01`, installed app)

Release builds of both host apps. CocoaPods needs a UTF-8 locale (`LANG=en_US.UTF-8`).

- Android: `./gradlew assembleRelease` in `<app>/android` (Expo: after `yarn expo prebuild`).
- iOS: `xcodebuild -workspace … -scheme … -configuration Release -sdk iphonesimulator`.

### Four device operations (`VER-MOB-02`)

| Operation | Android | iOS simulator |
|---|---|---|
| Install and open | `adb install -r`, `adb shell monkey -p <package> -c android.intent.category.LAUNCHER 1` | `simctl install`, `simctl launch` |
| Screen | `adb exec-out screencap -p` | `simctl io <device> screenshot` |
| Log | `adb logcat -c`, then `adb logcat -d` | `simctl spawn <device> log show --start … --predicate …` |
| Reset | `adb shell pm clear <package>` | `simctl uninstall`, then install |

### Three channels (`VER-03`) and what must not happen (`VER-04`)

- **Result:** the app is running after 30 seconds of observation; two screenshots show different frames.
- **State:** segment files keep appearing in the app cache (iOS simulator: `simctl get_app_container`).
  The local origin's request log shows each segment fetched once; a second launch fetches fewer
  (`VER-MOB-04`, outgoing requests and stored data).
- **Log:** no crash report, no unhandled JavaScript error, no refused or blocked request to
  `127.0.0.1`, no server stop that was not asked for (`VER-MOB-03`).

### Matrix (`VER-MOB-05`, oldest and newest system, mobile-only cases)

Two apps × two platforms × oldest supported and newest system. Cases: provider re-render, background
then foreground, network loss, killed and reopened. A cell that cannot be run is reported
**not accepted** with the reason.

### Rules for a run

- `VER-01` (no evidence, not done), `VER-02` (criteria written first, Given / When / Then),
  `VER-09` (see a new check fail first), `VER-08` (never weaken a check; a patched binary is
  diagnosis, not acceptance).
- `VER-05` (command line, exit code, machine-readable) → `accept:run` writes JSON; `jest --json`.
- `VER-07` (resettable) → `accept:reset` uninstalls the apps and restarts the local origin.
- `VER-10` (wait for conditions) → poll for the ready state and first segment, with a time limit.
- `VER-11` (evidence kept) → `artifacts/acceptance/<run-id>/`, not committed, with a report table.
- `VER-12` (a separate acceptor) → the run that accepts is not the one that wrote the change.
- `VER-MOB-06` (scripted screen driving) → Maestro only when a check needs taps.

### Per change (`AGT`)

Criteria → failing check → code → Release build of both apps → `accept:run` → report.

## 9. Exceptions to PRINCIPLES.md

- **`STR-01` (business module first, then layer)** — one library is one module, and moving files would
  change what is published. Instead: the layer table in section 4, enforced by `DEP-04`.
- **`COM-01` (modules do not share tables), `COM-04` (transaction boundary)** — there is no database.
  Instead: the verified-write flow (temporary file, check, promote) is the only way an entry is stored.
- **`COM-05` (generated client from a web contract)** — no backend. Instead: the native module
  specification is the contract and code is generated from it.
- **`DOM-03` (types inferred from a schema)** — a schema library would become a consumer dependency.
  Instead: type guards with tests. Limit: boundary parsing only.
- **`TST-03` (adapters tested with real services in containers)** — the adapters are native code and
  device files. Instead: the host app checks of section 8.
- **`ENV-07`, `ENV-08`, `ENV-09` (containers, one image per environment, database migrations)** — a
  library is not deployed. Instead: the published package is built once from a tag, and continuous
  integration refuses a tag that does not match the package version.
- **`VER-MOB-07` (visual checks on both platforms)** — the library draws nothing. Limit: host apps are
  only checked for content covered by system bars.
- **`VER-MOB-01` on real devices** — optional; simulator and emulator are mandatory.

## 10. Known gaps in this repository (found 2026-12-07, checked again 2026-12-15)

Remove a row once it is fixed.

| Rule | Gap |
|---|---|
| `LIBRARY-09` | `.yarnrc.yml` sets `nmHoistingLimits: workspaces`, so each app has its own `node_modules` |
| `LIBRARY-09` | root, `example/` and `example-expo/` each declare a different `react-native` version |
| `LIBRARY-09` | `example/` Xcode project hardcodes `../node_modules/react-native` |
| `LIBRARY-09` | root `@expo/config-plugins` is on a newer Expo release than `example-expo/` (not checked again on 2026-12-15) |
| `LIBRARY-08` | CI builds Android Debug only, has no iOS build and never launches an app |
| `LIBRARY-08` | real phones and the oldest supported systems (iOS 15.1, Android API 24) were never run: `not accepted` |
| `IOC-03` | `useProxyCacheProvider.tsx` builds a `CacheManager` when the module is imported (the default context) |
| `DEP-01` | application code imports `src/Libs/` directly; interfaces are only partly in place |
| `DEP-04`, `LIBRARY-01` | no boundary check and no API report |
| `LNT-05` | lint passes with 12 warnings (`no-inline-styles` in `example/`, `no-void` in one test) |
| typecheck | the root `tsconfig.json` excludes `example-expo/`, so CI never type-checks it (it passes by hand) |
| `DOM-01` | `PreCacheProvider.ts` has two empty `TODO` branches (HLS playlist already cached; waiting for download) |
| limit | the first seek on a large `.mp4` that is not cached waits for the whole download and can hold about twice the file in memory; see [performance.md](../performance.md) |
| limit | prefetch of a master playlist follows only its first variant; `prefetch.runInBackground` has no effect |
| limit | index mode: `getCachedFile()` returns `undefined`, no `HIT` status, index work grows with the square of the file count |
| limit | the publish workflow that builds the binaries from the release tag has never run |
