# Rust core spike — handoff to another machine (2026-12-08)

Side branch `feat/rust-core-spike`, cut from the head of pull request 30. **Never merge it.** Only
`docs/baseline/rust-go-no-go.md` is meant to be copied to `main`.

## Where it stopped

- Build finished: all five scopes passed their checks on this tree. `yarn prepare`, `typecheck`,
  `test` and `lint` exited 0.
- Evaluation round 1: **FAIL on completeness only** (four invariants had no task criterion).
  Spec conformance and all 24 Test Surface rows passed; no code change was asked. The criteria were
  then added to the local task board.
- Evaluation round 2 was stopped by the maintainer before a verdict. The QA hunt, the cut list, the
  sign-off and the ship report were **not run**. The run is closed as aborted.
- The go/no-go report reads **go (provisional)**.

## What did not travel with the branch

The run's task board, decision log, evaluation report and ledgers, and everything under `artifacts/`
(the device evidence the go/no-go report cites, and the size baseline) stay on the first machine.
Built libraries (`rust/dist/`) and the sample (`rust/.sample/`) are not committed.

## Set up (macOS only: the scripts use the macOS NDK toolchain)

1. `rustup` (the targets come from `rust/rust-toolchain.toml`), `ffmpeg`, Android NDK
   `27.1.12297006` and build-tools `36.0.0`, Xcode, CocoaPods.
2. `yarn install --immutable`
3. `bash scripts/rust/test.sh`
4. `bash scripts/rust/build.sh android` and `bash scripts/rust/build.sh ios`
5. `bash scripts/rust/sample.sh`
6. `bash scripts/rust/play-ios.sh` and `bash scripts/rust/play-android.sh` (emulator
   `Pixel_6_Pro` with a 16 KB page image, or set `RNCV_ANDROID_AVD`).

Run steps 4 and 5 before `pod install` or a Gradle build: without them the app builds without the
Rust core and `rustSpikeStart` rejects.

`bash scripts/rust/measure.sh` needs a baseline in `artifacts/size-baseline`. Copy that folder from
the first machine, or build `example/` in Release at commit `df438e7` (four-ABI APK, and the stripped
executable of an unsigned `iphoneos` build, named `app-release.apk` and `ios-binary-stripped`).

## Still open

- Refusal of a bad certificate: never run on Android, nor inside either app.
- `example-expo/`: not built. Not tried, but likely: with `rust/dist/` present its Android build
  cannot resolve the certificate verifier, because only `example/` declares that Maven repository.
- `rustfmt` and `clippy`: not run.
- `package.json` `eslintIgnore` does not list the iOS build folders; `yarn lint` can fail on `.ts`
  video segments copied there.
- On Android the first status line of `example/` is sometimes drawn under the status bar.
- One `yarn test` run had one failed suite that was not identified; later runs passed.
