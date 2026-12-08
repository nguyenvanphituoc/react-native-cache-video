# rust-core-proof — ship report

Shipped over a FAIL verdict, with the cut list below.

Status: BUILT, partly verified (iOS simulator only), not deployed. Evaluated: spec conformance and Test Surface
conformance, 42 of 48 criteria pass. Not evaluated: anything on Android after the last change to `example/`.
QA: did not run, because no round passed.

**Still to do on an Android machine, before an npm release:**

```bash
bash scripts/acceptance/release-cells.sh cli-android
```

```bash
bash scripts/acceptance/release-cells.sh expo-android
```

Also check there that a Debug build of `example/` still reaches Metro.

## Decision log

### 1 · question · Intake & Config defaults · keep the defaults
- **Reason:** Neither the pitch nor any settings file gives eval dimensions, models or an attempt budget, so the documented defaults stand: eval dimensions `auto`, exec/eval/qa = sonnet, attempt_budget = 5. round_budget = 2 follows the pitch's ~1 week appetite. This is the first gate; there was no earlier log.
- **Rejected:** other models or budgets (nothing in the pitch asks for them); one round (a failed evaluation would leave no round for the fix).
- **Read:** `run trace: run-args.json`, `run trace: receipt.json`, `shapeup/rust-core-proof/shaping/shaping.md`, `shapeup/rust-core-proof/project-profile.md`.
- **Rests on:** nothing.
- **Assumed:** the defaults are as the loop describes them; no file read here defines them.
- **Review first:** yes.

### 2 · Intake & Config · proceed
- **Reason:** The settings fit a one-week pitch of three requirements (R0, R1, R6), and sonnet meets the model floor. `yarn prepare` exists, an iOS simulator is booted with more available for the second-simulator check, the AVD `Pixel_6_Pro` exists, and `origin/main` is at c5af40d as the pitch states.
- **Rejected:** `abort` — no model below the floor, no mismatch between budgets and appetite, and nothing found that the checks cannot start on.
- **Read:** `run trace: run-args.json`, `receipt.json`, `gates.jsonl`, `intake.md` (identical to `shaping.md`), `digest.md`, `shapeup/rust-core-proof/shaping/breadboard.md`, `project-profile.md`.
- **Rests on:** 1.
- **Assumed:** (a) Only the iOS 27.0 runtime is installed; this is enough because the pitch rules out an oldest-and-newest matrix, although the stack profile (VER-MOB-05) asks for one. (b) The stack profile's known gap "both host apps crash at launch on the newest iOS" looks out of date, since both apps now carry scene-delegate code; not verified by a launch. (c) The existing L0 `proceed` row in `gates.jsonl` is the one written when the run opened, not this agent's answer.
- **Review first:** yes.

### 3 · Orient Review · proceed
- **Reason:** No unknown blocks mapping. The largest unknowns are in the four Release builds (R0), which were not spiked: they are build and launch outcomes that reading code cannot settle, and the pitch's own slice answers them (small defects fixed here, a large one becomes a raw idea). The traced area (R1) is the one requirement that needs new code driving the live server, and its load-bearing claims match the source.
- **Rejected:** `abort` — nothing found that stops the plan being drawn. A send-back — the two gaps orient flagged (`example-expo/` shows no readiness text although the breadboard calls U2 existing; the check report U8 has no file location) come from the pitch and breadboard, not from orient's work, and planning can settle both.
- **Read:** `run trace: decision-log.md`, `orient/code-surface.md`, `orient/hill-signal.md`, `orient/spike-ios-stop-503.md`, `orient/discovered-seed.md`, `results/orient.json`, `breadboard.md`, `intake.md`, `digest.md`, `discovery/ledger.md`, `src/Libs/httpProxy.ts`, `src/ProxyCacheManager.ts` (enable and disable), `ios/CacheVideoHttpProxy.mm` (503, start, stop), `example/src/App.tsx`, `example-expo/src/App.tsx`.
- **Rests on:** 2.
- **Assumed:** (a) The origin fetch stays open long enough for the stop check; the 60 s figure is `react-native-blob-util`'s documented default as orient read it, not opened here. (b) Nothing was built or launched, so no runtime behaviour is proved. Open for planning: how the server is observed in `example-expo/` (an indicator, or logs and the cache folder); where the check report lives; which origin never answers (a listener on the Mac, or an address that never connects); iOS `stop` and `start` touch the global `_webServer` from different queues, so the R1 run must also see the server come back.
- **Review first:** yes.

### 4 · Wiring Review · proceed
- **Reason:** Each of the three use cases has one engine, seam, entry point and affordance, and `useProxyCacheManager` and the two bridge-server methods the stop check needs are reachable from `src/index.tsx`. Open defect in the spec, not in the wiring: `spec/usecases/UC-03-CheckNetworkRefusal.md` (step 1, `WIDE_BIND`, TS-ERR-WIDE_BIND) and `task for UC-03 network refusal` require a listener on `127.0.0.1` only, but with `BindToLocalhost` (`ios/CacheVideoHttpProxy.mm:141`) the vendored `ios/GCDWebServer/GCDWebServer/Core/GCDWebServer.m` binds `127.0.0.1` (line 531) and `::1` (line 551). A script written to that text fails on correct behaviour. The repair is to read "loopback addresses only (`127.0.0.1` or `::1`)", not to change native code. It must be made before Board Review crosses.
- **Rejected:** `abort` — nothing stops the plan. A send-back — what this gate checks holds; the defect is a wording fix in the spec that Board Review still sees before anything is built.
- **Read:** `run trace: decision-log.md`, `wiring-map.md`, `spec/usecases/_index.md` and the three use cases, `spec/_index.md`, `spec/ux-behavior.md`, `spec/domain-model.md`, `requirements.md`, `shaping/shaping.md`, `shaping/breadboard.md`, `the task files`, `discovery/ledger.md`, `orders/plan-wire.json`, `results/plan-wire.json`, `src/index.tsx`, `src/Hooks/index.ts`, `src/Hooks/useProxyCacheProvider.tsx`, `src/ProxyCacheManager.ts` (enable and disable), `example/src/App.tsx`, `example-expo/src/App.tsx`, `ios/CacheVideoHttpProxy.mm`, `ios/GCDWebServer/GCDWebServer/Core/GCDWebServer.m`.
- **Rests on:** 3.
- **Assumed:** (a) The UC-03 and task for UC-03 network refusal wording is repaired before Board Review; Board Review should send back if it still says `127.0.0.1` only. (b) The iOS launch argument and the stored result can be read and written from JavaScript (React Native `Settings`) without new native code; not verified. (c) `scripts/acceptance/stop-check.sh`, named in UC-02's Test Surface and task for UC-02 stop check but not in the wiring row, is a driver of the launch-argument trigger and not a second engine.
- **Review first:** yes.

### 5 · Board Review · proceed
- **Reason:** The plan covers the pitch: the two scopes share no write path (and `runtime-checks` depends on `release-runs`), each is anchored to use cases, and REQ-0, 1, 6, 7 and 8 are each graded by a task criterion and claimed by a scope. Breadboard Places with UI affordances (P1, P2, P3, P6) each have a screen; P4 holds code only. The wording condition of entry 4 is met in UC-03 (step 1, `WIDE_BIND`, TS-ERR-WIDE_BIND) and the fourth task.
- **Rejected:** `abort` — nothing stops the build. A send-back — no requirement is ungraded, no file has two writers, no use case or screen is missing. The narrow substrates (see Assumed a) were weighed for a send-back; which file a defect will touch is unknown until a check finds one.
- **Read:** `run trace: decision-log.md`, `shaping/shaping.md`, `shaping/breadboard.md`, `requirements.md`, `scopes/release-runs.md`, `scopes/runtime-checks.md`, `scope-board.md`, `spec/usecases/_index.md` and the three use cases, `spec/ux-behavior.md`, `wiring-map.md`, `project-profile.md`, the four task files, `working/req-ac-table.md`, `discovery/ledger.md`, `results/plan-scopes.json`, `run-args.json`, `README.md` (network settings), the tracked file list of `example/`, `example-expo/` and `plugin/`.
- **Rests on:** 3, 4.
- **Assumed:** (a) The pitch says small defects found by the checks are fixed here, but neither scope may write the library (`ios/`, `android/`, non-test `src/`, `plugin/`), and `release-runs` may not write the CLI app's Gradle files or `example/ios/CacheVideoExample/`. A small fix there is expected to come back as a discovery and the loop to widen that scope's contract; it must not be worked around by shell, nor treated as a large defect only because the fence refused it. (b) The iOS launch argument and stored result work from JavaScript without new native code (entry 4b); not verified. (c) `runtime-checks` changes `example/src/` after the CLI cells are observed, so that evidence predates the stop check; `stop-check.sh` needs a rebuilt app. (d) `README.md` is in no scope; its existing loopback-only sentence is taken as enough, since no requirement asks for more.
- **Review first:** yes.

### 6 · Round Close · proceed
- **Reason:** The round is fit to evaluate: 4 of 4 tasks done, both scopes green (`release-runs` 4/4 rebased from 5, `runtime-checks` 3/3), verdict hashes match the trial rows, no tracked diff against either kept ref, `yarn prepare` exit 0, and a re-run here gave `yarn typecheck` exit 0 and 398 of 398 tests passing. The earlier `typecheck` failure at the build gate was fixed in `release-runs` attempt 2.
- **Rejected:** `abort` — nothing stops evaluation. A send-back — the weak points below are limits of evidence and report wording for the judge to grade, not unfinished build work.
- **Open for Verdict and the census:** (a) The Android cells were observed only before `runtime-checks` changed `example/src/App.tsx` (stop check UI, `SafeAreaView`, an Android-only top padding never built), so the `cli-android` pass is not evidence about the current app; Android is left to the PO on another machine. (b) `docs/baseline/rust-core-proof-release.md` still says the readiness text is partly under the status bar, which the latest iOS screenshot shows fixed; it cites the first runs' folders (all present), not the later iOS runs, and does not say the Android rows predate the app change. (c) The "Run stop check" button was never tapped. (d) A jest worker SIGSEGV in `plugin/__tests__/plugin.test.ts` occurs now and then (not seen in this re-run); `example-expo/` `tsc` still fails as before. (e) `example/src/App.tsx` was first rewritten by a shell command the write hook does not see; the path is inside that scope's substrate.
- **Read:** `run trace: decision-log.md`, `build/r1.md`, `discovery/ledger.md`, `t0/trials.jsonl`, the three files in `t0/verdicts/`, the three build results, both scope contracts, task statuses, `gates.jsonl`, both `docs/baseline/rust-core-proof-*.md`, the diff of `example/src/App.tsx`, `artifacts/acceptance/20261208T041304Z-cli-ios/screen-1.png`.
- **Rests on:** 5 (its Assumed c is what point (a) is).
- **Assumed:** the PO instruction (iOS simulator only, Android tested elsewhere) is as the loop and the discovery ledger record it; it is why the two Android fixtures are gone.
- **Review first:** yes.

### 7 · Verdict · loop
- **Reason:** The judge's verdict is FAIL (2 of its criteria, 2 major bugs) after round 1 of 2, so one round is left. Both bugs are report wording with no stored observation behind it: release report, the Debug/Metro paragraph; runtime report, the "frames at 20 and 28 seconds" and "answered 502 before the stop" claims. The repair is small and needs no Android machine.
- **Rejected:** `stop` — it would leave the last round unused and send two repairable text defects to the census.
- **For round 2 (the last):** (a) Both scopes need an order: `release-runs` owns the release report, `runtime-checks` the runtime report. (b) Not flagged by the judge, same rule: the runtime report's new line that the button "was also tapped once by hand" has no stored observation under `artifacts/acceptance/` (no button file there), and the discovery ledger and entry 6(c) still say it was never tapped. Round 2 should either store an observation made by the build and name its folder, or take the claim out or mark it not accepted; the same sweep applies to any other sentence in both reports. (c) A claim that cannot be re-observed here (Android Debug) is rewritten, not re-asserted. A committed report cannot cite the judge's evidence folder.
- **For the PO:** the two report edits made since Round Close were the loop's own, outside any order. The judge saw `git reflog` "reset: moving to HEAD" at 11:08:12 +07 during the run (also in the reflog here; stash list empty; who ran it is not recorded). The judge also notes, ungraded, that both readiness indicators show "failed" without the reason the UX text asks for, and that the Android evidence predates the current example app.
- **Read:** `run trace: decision-log.md`, `results/evaluate-r1.json`, `evaluation/EVAL-FEATURE-rust-core-proof.md`, `gates.jsonl`, `run-args.json`, `discovery/ledger.md`, both `docs/baseline/rust-core-proof-*.md`, both scope contracts, the file listing of `artifacts/acceptance/` (searched for the 502 text and button files), `git reflog`.
- **Rests on:** 6 (its points b and c).
- **Assumed:** the hand tap happened as the report says; nothing read here shows it or says who made it.
- **Review first:** yes.

### 8 · Round Close · proceed
- **Reason:** The round is fit to evaluate, over an unfinished board (a flagged warn, not a clean pass): 2 of 4 tasks done, the first two `in_progress` because their Android criteria and "Debug builds still reach Metro" were skipped under the PO's iOS-only instruction, which no build on this machine can repair. Both scopes are green (`release-runs` 4/4, `runtime-checks` 3/3), verdict hashes match the trial rows, the five fixture check files hash as in the verdicts, `yarn prepare` is 0 in the build gate, and a re-run here gave `yarn typecheck` 0, `yarn lint` 0 and 398 of 398 tests passing.
- **Rejected:** `abort` — it would end the run with the round 2 report repairs never evaluated. A send-back — nothing the loop can repair on this machine is left unbuilt.
- **Open for Verdict and the census:** (a) This is the last round: any criterion graded FAIL, the skipped ones included, goes to the Cut-List Review. (b) `cli-android` is now `not accepted` in the release report; `expo-android` stays `pass` on `20261208T033416Z-expo-android`, an earlier run than the iOS cells. No later build result lists a change under `example-expo/`; the worker says its assumption rests partly on evidence outside `artifacts/`. (c) Entry 7(b) is only partly met: the runtime report still says the hand tap was "reported", from screenshots taken before the cited build, and marks only playback after a tap as not accepted; the first round's ledger line saying the button was never tapped still stands. (d) The cited folder `20261208T044640Z-stop-check` holds a `run.log` the worker added by hand; the scripts do not store command line or exit code themselves. (e) The kept refs compared at entry 6 do not hold the untracked new files (scripts, tests, new sources, both reports), so "no diff against the kept ref" says nothing about them.
- **Read:** `run trace: decision-log.md`, `build/r2.md`, `results/release-runs-r2-a1.json`, `results/runtime-checks-r2-a1.json`, `results/release-runs-r1-a2.json`, `t0/verdicts/r2-a1-t1.json`, `t0/verdicts/r2-a1-t2.json`, `t0/trials.jsonl`, `gates.jsonl`, `discovery/ledger.md`, task statuses and criteria, both scope contracts, both `docs/baseline/rust-core-proof-*.md`, the listing and `result.txt` files under `artifacts/acceptance/` for the cited iOS runs, `git diff example-expo/`.
- **Rests on:** 6, 7.
- **Assumed:** the PO instruction (iOS simulator only, Android tested elsewhere) is as the discovery ledger records it. No screenshot was opened for this entry.
- **Review first:** yes.

### 9 · Verdict · stop
- **Reason:** The judge's verdict is FAIL (6 of 48 criteria, 1 major bug) and round 2 of 2 is used. All six have one cause: `cli-android` has no Release run of the current `example/` app (the newest, `20261208T033154Z-cli-android`, is older than the last change to `example/src/App.tsx`), and the release report itself reads `not accepted`. It is not a code defect and cannot be run on this machine (iOS only, PO instruction). The run goes to the Cut-List Review.
- **Rejected:** `loop` — no round is left, and another build here could not produce the missing Android run.
- **For the Cut-List Review:** (a) The requirement "Release builds of both host apps run on an iOS simulator and an Android emulator" is met for three cells, not for `cli-android`; nothing is marked CUT (PO-approved), and the PO's instruction to test Android elsewhere is a limit on where checks run, not a recorded cut. The census decides it. The judge's repair: run `bash scripts/acceptance/release-cells.sh cli-android` on the Android machine. (b) `expo-android` passes on `20261208T033416Z`, a run older than the iOS cells; no later change under `example-expo/` is listed. (c) Unproven or open, not among the six: "Debug builds still reach Metro" (`not accepted`); the runtime report still carries a hand tap that nothing stored shows (entry 7b only partly met; the judge passed the line because it says so itself, and tapped the button in its own evaluation); both readiness indicators show "failed" without the reason; the first two tasks stay `in_progress`.
- **For the PO:** round 1 passed these six on an Android run that already predated the app change; the judge calls that lenient. Nothing regressed between rounds. `scope runtime-checks` is graded PASS.
- **Read:** `run trace: decision-log.md`, `results/evaluate-r2.json`, `evaluation/EVAL-FEATURE-rust-core-proof.md`, `evaluation/.verdicts-FEATURE-rust-core-proof.jsonl`, `discovery/ledger.md`, `gates.jsonl`, `run-args.json`, `docs/baseline/rust-core-proof-release.md`, the hand-tap lines of the runtime report, `requirements.md` (the first two rows), the Android folder list under `artifacts/acceptance/`, the hashes of the two round 2 T0 verdicts (they match the judge's citations).
- **Rests on:** 7, 8 (its point a).
- **Assumed:** no round passed, so as far as this entry can tell no QA hunt is owed at Ship Sign-off.
- **Review first:** yes.

### 10 · Cut-List Review · accept-cut-list
- **Reason:** Against the baseline (the release never observed as a Release build in both host apps, some behaviour never seen at runtime) what is here is better: three of four cells pass, and the 503-on-stop and network-refusal checks pass on the iOS simulator. All six failed criteria trace to REQ-0 and one missing run (`cli-android` of the current `example/` app), which this machine cannot make; no file of the published package changes except new tests.
- **Rejected:** `ship-all` — it would treat `cli-android` as done, and the release report itself reads `not accepted`. A send-back — the list names the missing run, and the omissions below are notes, not changes to what ships.
- **What the PO is accepting:** (a) REQ-0, a must-have, is carried unfinished and is not `CUT (PO-approved)`: run `bash scripts/acceptance/release-cells.sh cli-android` on the Android machine and rerun `expo-android` there. The pitch's "unblock the release" is not met for that cell until then. (b) On the same machine, check that a Debug build of `example/` still reaches Metro: this run changed the app's network security config and no Debug build was observed. (c) The readiness indicator showing "failed" with no reason is a small defect left unfixed, although the pitch says small defects are fixed here.
- **Not in the census list, from the ledger:** one black player with nothing cached on `example/` Android right after a cold emulator boot (seen once, cause unconfirmed; watch for it in the rerun); the app process gone in the injected-fault run `20261208T042617Z-cli-ios` (cause not established; the release report says so).
- **Read:** `run trace: decision-log.md`, `reports/hammer-census.json`, `discovery/ledger.md`, `shaping/shaping.md`, `requirements.md`, `results/evaluate-r2.json` (failed and REQ-7 criteria, the bug), both `docs/baseline/rust-core-proof-*.md`, `artifacts/acceptance/20261208T042617Z-cli-ios/result.txt`, `git status`, `git diff --stat`, the diff of `example/android/app/src/main/AndroidManifest.xml`.
- **Rests on:** 8, 9.
- **Assumed:** REQ-7's runtime evidence is the Android run `20261208T033154Z`, older than the change to `example/src/App.tsx`; taken as still good because that change is in the JavaScript UI, not the manifest or network config.
- **Review first:** yes.

### 11 · Ship Sign-off · ship
- **Reason:** The census says `ship-now` with nothing blocking, its list was accepted at entry 10, no round passed so no hunt is owed, and all eight dispatch receipts ran `claude-sonnet-5-5` against `sonnet` asked. The one failed requirement is a missing observation that this machine cannot make. A re-run here gave `yarn typecheck` 0, `yarn lint` 0 errors (12 warnings) and 398 of 398 tests.
- **What `ship` means:** go for the pull request the PO asked for. It is not an npm release (publishing is a no-go of the pitch), and it does not make the change done: the stack profile's `LIBRARY-08` requires all four host cells, and `cli-android` is `not accepted`. The verdict stays FAIL, 42 of 48.
- **Rejected:** `hold` — it would end the run `escalated` over the accepted cut list, and nothing left can be repaired on this machine.
- **For the PO, before merge or release:** on the Android machine run `bash scripts/acceptance/release-cells.sh cli-android` and `bash scripts/acceptance/release-cells.sh expo-android`, and check that a Debug build of `example/` still reaches Metro. The pull request should say these are open. `docs/planning/v1/` and `shapeup/rust-core-spike/` are untracked and belong to no scope of this run; they should not go into the pull request unnoticed.
- **Read:** `run trace: decision-log.md`, `reports/hammer-census.json`, `shapeup/rust-core-proof/REPORT.md`, `gates.jsonl`, `receipts/dispatch.jsonl`, `run-args.json`, `shaping/shaping.md`, `docs/baseline/rust-core-proof-release.md`, `git status`, `git diff --stat`, the diff of `example-expo/`.
- **Rests on:** 9, 10.
- **Assumed:** (a) The PO's iOS-only instruction and request for a pull request are as the loop and the ledger record them. (b) The Android evidence still describes the code it is cited for (`expo-android`, and the network rule in `example/`); file times cannot show it, as the files read carry one time just after the `git reflog` reset noted at entry 7.
- **Review first:** yes.

## Learning

- The five build orders loaded one rule, `te-e1fd52a1` (on probation, about Android test reports breaking lint).
- At the close the run filed one new build lesson on probation: a verification report states a claim only when a
  stored observation backs it.
- The knowledge-base review says `te-e1fd52a1` should be retired, because a scope again needed a second attempt
  while the rule was loaded (the cause was a type check error, not the one the rule is about). That change was not
  applied in this run.
- The decision log above includes the two entries written at and after Ship Sign-off.

## Outcome

- Verdict: FAIL. Rounds: 2 of 2.
- Tasks: 2 of 4 done (stop check, network refusal). The two Release-build tasks are unfinished: Android and Debug criteria were not run.
- Models: asked for sonnet (build, evaluation, QA). Ran: claude-sonnet-5-5 for orient (1), build (5) and evaluation (2).

## Verification

| Scope | Fixtures | Trials | Last status | Regressions |
|---|---|---|---|---|
| release-runs | 4 of 4 | 3 | kept, green | none (fixtures went from 5 to 4: Android runs were removed from them) |
| runtime-checks | 3 of 3 | 2 | kept, green | none |

## Requirements

| Requirement | Source | Graded by | Verdict |
|---|---|---|---|
| REQ-0 Release builds of both host apps run on iOS simulator and Android emulator | shaping.md R0 | UC-01 | FAIL (`cli-android` not run on the current app; `expo-android` rests on an earlier run) |
| REQ-1 iOS stop answers a waiting request with 503 | shaping.md R1 | UC-02 | PASS |
| REQ-6 proxy refuses the Mac's network address (iOS) | shaping.md R6 | UC-03 | PASS |
| REQ-7 CLI Android Release reaches 127.0.0.1, loopback only | shaping.md A1 | UC-01 | unit test passes; runtime evidence is from the earlier Android run |
| REQ-8 stop check in the example app | shaping.md A2 | UC-02 | PASS |

## Cut list and known gaps

Compared with the pitch's problem statement (there is no separate baseline file). Nothing blocks shipping.

- CARRY (must-have, REQ-0, cuttable): cli-android Release run of the current example app, not run on this machine (PO: iOS simulator only; PO tests Android elsewhere). Command: bash scripts/acceptance/release-cells.sh cli-android. Last run predates example/src/App.tsx top padding.
- CARRY (part of REQ-0): rerun expo-android on the PO's Android machine; its pass rests on an earlier run
- ~ Debug build reaching Metro after the cleartext config: not observed
- ~ stop-button hand tap and playback after it: not accepted in the runtime report
- ~ readiness indicator shows 'failed' without the reason the UX text asks for
- ~ acceptance scripts do not store their command line or exit code with the evidence
- ~ SafeAreaView deprecated; react-native-safe-area-context would replace it
- ~ pre-existing: example-expo tsc fails; VideoList.tsx comment names a board id; plugin test jest worker SIGSEGV once
- ~ example/ Android once showed a black player with nothing cached right after a cold emulator boot (cause unconfirmed)
- ~ app process gone in the injected-fault run 20261208T042617Z-cli-ios (cause not established)

## What did not finish

- UC-01: the `cli-android` Release run, the `expo-android` rerun, and the Debug build reaching Metro.
