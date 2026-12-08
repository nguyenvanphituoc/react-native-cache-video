# Rust core spike — passed in round 2 of 3, provisional go; the branch is never merged

Run `rust-core-spike-20261208T135317Z-70943a8e`, 2026-12-08. The deliverable is
`docs/baseline/rust-go-no-go.md`. Nothing was merged, pushed, published or deployed.

**Owed outside this run:** the library's own proxy crashes the Android `example/` app when it is
launched with no network. That server code is the same on `main`.

## Decision log

One log per run. Entries marked `Review first: yes` are on top, the rest follow in order; the
numbers are the order of the decisions.

### 1 · question · Intake & Config, round budget · keep 3 rounds
- **Reason:** The pitch says "~5 weeks", which is not one of the sizing rows (1 week gives 2 rounds, 2 weeks 3, 6 weeks 4). 3 is already in the launch record and in the local settings and is also the documented default, so keeping it changes nothing written and is the easiest choice to undo.
- **Rejected:** 4 rounds (the nearest row, 6 weeks): needs the run to be re-opened and would give a spike more rounds than anything shows it needs. 2 rounds: below the row for 2 weeks, so too small for 5 weeks.
- **Read:** `run trace: run-args.json`, `run trace: intake.md`, `.claude/settings.local.json`, the plugin's `skills/building/resources/intake/open-run.md`, `shapeup/rust-core-spike/HANDOFF.md`.
- **Rests on:** nothing.
- **Assumed:** Much of the code is already committed on this branch, so the rounds are expected to go to re-checking and small fixes. This rests on the handoff note from the other machine, which this run has not re-checked.
- **Review first:** yes (an assumption).

### 2 · Intake & Config · proceed
- **Reason:** The settings fit the pitch and the project: the staged pitch and breadboard match the committed files, exec, eval and qa are sonnet (at the floor), budgets are 3 rounds and 5 attempts, and the profile is a library with `yarn prepare` as its build check. The tools the handoff lists are present here, and the app launches are owned by the two playback scopes' checks, so having no launch probe leaves no gap.
- **Rejected:** `abort`: no preflight failure, no missing tool and no setting that contradicts the pitch was found.
- **Read:** `run trace {run-args.json,intake.md,breadboard.md,receipt.json,gates.jsonl}`, `shapeup/rust-core-spike/{project-profile.md,HANDOFF.md,requirements.md,scope-board.md,shaping/}`, the check commands in `shapeup/rust-core-spike/scopes/*.md`, `scripts/rust/play-ios.sh` (first 80 lines), `.claude/settings.local.json`, `example/ios/CacheVideoExample/` (scene delegate), and read-only tool checks (rustc 1.100.1 with the 7 targets, rustfmt, clippy, AVD `Pixel_6_Pro` on a 16 KB page image, NDK 27.1.12297006, build-tools 36.0.0, ffmpeg, CocoaPods 1.16.2, Java 17, Node 24, Xcode 27.2).
- **Rests on:** 1.
- **Assumed:**
  - (a) The maintainer agreed to install Rust, as the pitch requires; the profile and the loop say so, I did not see the agreement.
  - (b) The spike is judged against the pitch (`example/` on one iOS simulator and one Android emulator). The stack profile also asks for `example-expo/` and an oldest-and-newest system matrix (LIBRARY-08, VER-MOB-05); the pitch does not, and the branch is never merged.
  - (c) The only iOS runtime here is 27.0 and no simulator is booted now (the profile says one is). The iOS check boots its own. The stack profile's "crashes on the newest iOS" gap looks out of date because `example/` has scene-delegate code; no launch has proved it on this machine.
  - (d) `yarn prepare` does not compile Rust, so a green build check says nothing about the Rust core. Only the scope checks do. `rust/dist/` and `rust/.sample/` are absent here, so the first checks build them from source.
  - (e) For later gates: `docs/baseline/rust-go-no-go.md` is already committed and reads "go (provisional)", but the evidence it cites stayed on the other machine. Its figures and results are unproven until this run reproduces them.
  - (f) For the size measurement: `artifacts/size-baseline` exists but is empty. The loop is to fill it from commit `df438e7` before the `measure-report` scope.
  - (g) The `proceed` row for this gate already in `gates.jsonl` was written when the run opened; it is not this agent's answer.
- **Review first:** yes (assumptions).

### 3 · Orient Review · proceed
- **Reason:** The spike probed the main risk of this run (the code exists; can its results be got again here?) and got them for the core: 22 tests, 7 target builds and 16 KB library alignment. The baseline build logs also show `example/` building in Release here without the core (iOS device SDK, four Android ABIs). What is left (builds with the core, playback on both devices) is what the two playback scopes' checks run, so no unknown blocks mapping.
- **Rejected:** `abort`: no breadboard element lacks a home, and a failed device run is a result for the go/no-go report, not a reason to stop before mapping.
- **Read:** `run trace: orient/{code-surface,hill-signal,spike-evidence-reproduction,discovered-seed}.md`, `results/orient.json`, `discovery/ledger.md`, the orient order and dispatch receipt, both copies of the breadboard (identical), `shapeup/rust-core-spike/{requirements.md,scope-board.md,scopes/,project-profile.md,HANDOFF.md}`, parts of `docs/baseline/rust-go-no-go.md`, `src/__tests__/rust-report.test.ts`, `scripts/acceptance/lib.sh` and `scripts/rust/measure.sh`, `artifacts/size-baseline/`, the baseline build script and logs, and spot checks of the code map against the source (they matched).
- **Rests on:** 2.
- **Assumed:**
  - (a) Builds with the core and playback on the simulator and the emulator will work here as the handoff reports. Nothing of this has been seen on this machine.
  - (b) The pitch does not ask for a bad certificate to be refused inside an app: it asks for one HTTPS test request (part A4, rabbit hole RH2), and no requirement says more. So nothing is added for it; the report must keep stating that limit.
  - (c) For Round Close, Verdict and Ship Sign-off: `rust-report.test.ts` checks text only, so a green `measure-report` check does not show the report matches this machine. The report must point to this run's evidence. What this run does not observe again (including the four claims no script produces) must be removed or written as not accepted or not measured. Its `rustfmt` and `clippy` rows are wrong here (`cargo fmt --check` fails, clippy passes); correcting them may need the test changed with them, without making it looser.
  - (d) For Board Review: the handoff says the other run failed evaluation round 1 because four invariants had no task criterion. The task board did not travel, so check this again.
  - (e) Corrects 2(c): the iOS check does not boot the simulator present here by itself, because its fallback name is "iPhone 18 Pro". It does use a booted iPhone, so the loop is to boot "iPhone 18 Pro Max" first. For Android, no emulator is running now, so the check starts `Pixel_6_Pro`; any other running emulator would be used instead, and `RNCV_Root_API_36` does not have 16 KB pages.
  - (f) Closes 2(f): `artifacts/size-baseline` is now filled from `df438e7`, built on this machine with the same build commands `measure.sh` uses.
  - (g) The branch starts from `df438e7` (the unmerged `rust-core-proof` head), not from `origin/main` as the breadboard says. The project profile records this as the maintainer's request, so size and behaviour are compared with that commit.
- **Review first:** yes (assumptions).

### 5 · Board Review · proceed
- **Reason:** The plan covers the pitch: each of the 11 requirements has a task criterion and a scope that claims it, all five scopes are anchored to a use case, every file two scopes write is declared shared, and the four breadboard Places each have their own section in the behaviour spec with none deferred. All seven use-case invariants now have a task criterion and each of the 24 Test Surface rows is met by a task criterion or a check a criterion runs, which closes the gap named in 3(d).
- **Rejected:** `abort`: no requirement is ungraded or unclaimed, no scope lacks a use case, no Place lacks a section, and no shared file is undeclared.
- **Read:** `shapeup/rust-core-spike/{shaping/shaping.md,shaping/breadboard.md,requirements.md,scope-board.md,scopes/,HANDOFF.md,project-profile.md}`, `shapeup/rust-core-spike/spec/` (index, domain model, behaviour, contract, use-case index, all six use cases), `run trace: tasks/`, `results/plan-spec.json`, `discovery/ledger.md`, `gates.jsonl`, `scripts/rust/measure.sh`, the checked values in `scripts/rust/{play-ios,play-android}.sh` (by search), `src/__tests__/rust-report.test.ts`, `docs/baseline/rust-go-no-go.md`, the test names in `rust/`, and the diff of `package.json` against `df438e7` (empty).
- **Rests on:** 3, 4.
- **Assumed:**
  - (a) The loop builds `ios-playback` and `android-playback` one at a time. They share `rust/Cargo.toml`, `rust/Cargo.lock`, the spike component and both `tsconfig` files, and neither depends on the other, so only the loop's own order keeps them apart.
  - (b) For Round Close and Cut-List Review: `measure-report` depends on both playback scopes, but a failed platform is a "no-go" result, not a reason to skip the report (REQ-13 to REQ-15 note, REQ-5). If a playback scope does not go green, the report is still owed and is not something to cut.
  - (c) For Verdict: several criteria are probes no scope check runs (the missing-library row, the empty baseline and the `OVER` row of the measurement; the cited folders of the report; looking at the two screenshots). A green T0 does not show them. 3(c) still stands.
- **Review first:** yes (assumptions).

### 6 · Round Close · proceed
- **Reason:** Round 1 is fit to evaluate: all 7 tasks are done, all five scopes are green on attempt 1, the five T0 files match their recorded hashes, the check files they ran are unchanged since, and the cited iOS and Android runs show the app alive, playing and seeking from the Rust core. Type check and the 423 tests passed again when re-run for this entry, and the two changed scripts (a launch flag in the Android check, an extra record file in the measurement) loosen no check.
- **Rejected:** `abort`: no task is unfinished, no scope is red, and no evidence was found missing or changed after it was recorded.
- **Read:** `run trace {build/r1.md,tasks/_index.md,t0/trials.jsonl,t0/verdicts/,results/*-r1-a1.json,discovery/ledger.md,receipts/dispatch.jsonl}`, the refusals of this run in `run trace: decisions.jsonl`, the diffs of the three changed tracked files, `result.txt`, request logs, certificate files and both screenshots in `artifacts/acceptance/20261208T142708Z-rust-ios` and `.../20261208T143614Z-rust-android`, `environment.txt` in `.../20261208T144347Z-rust-measure`, `rust/dist/evidence/host-probe.txt`, and the two running-app server probes in the session scratchpad.
- **Rests on:** 3, 5. The loop built the two playback scopes one at a time, as 5(a) required (dispatch receipts).
- **Assumed:**
  - (a) `yarn prepare` and `yarn lint` passed as the build note says; they were not re-run for this entry.
  - (b) The loop reports that it wrote a result by hand for the first `rust-core` order, which had a schema error and was never dispatched. The refusal ledger shows its writes to order files refused as frozen by that order. The one dispatch receipt, the worker's result that replaced the placeholder and the T0 run made after it are what this gate relies on, so no evidence rests on the placeholder. For Retro Ownership: this looks like a harness matter, not a worker rule.
  - (c) For Verdict: the running-app proof that the answering server is the Rust core (REQ-10) is stored only in the session scratchpad, not under `artifacts/`. The Android cases without the sample and without the library were made by removing parts from the built APK, not by a build without them. The screen check cannot tell a frozen spike player from a moving library demo; in the two cited runs the spike player did move (Android clock 14.000 s to 21.967 s). `host-probe.txt` was taken against an earlier copy of the sample (9633238 bytes) than the devices played (9509409 bytes). Re-running the iOS check rewrites one line of `example/ios/Podfile.lock`, which has to be restored. 5(c) still stands.
  - (d) For Cut-List Review: one must-have line of the discovery ledger stays open: `cargo fmt --check` fails on six files under `rust/`. No criterion asks for it, no scope fixed it, and the report records it as not accepted.
  - (e) The three tracked changes of this round are not committed; the evaluation is of the working tree on top of `2c3baa6`.
- **Review first:** yes (assumptions).

### 7 · Verdict · loop
- **Reason:** Round 1 failed (76 of 78 criteria, one bug): the go/no-go report says the players requested no form of the server's answers other than 206 ranges for the MP4, and the request logs it cites also hold 16 (iOS) and 17 (Android) whole-file 200 answers with no `Range`. The repair is one passage of `docs/baseline/rust-go-no-go.md`, inside the `measure-report` scope, and 2 of the 3 rounds are left.
- **Rejected:** `stop`: it would send a false statement in the spike's main deliverable to the census with budget unused and a small repair available.
- **Read:** `run trace {evaluation/EVAL-FEATURE-rust-core-spike.md,results/evaluate-r1.json,discovery/ledger.md,gates.jsonl,run-args.json}`, the evaluator's dispatch receipt, `report-scan.txt`, `ios-live.txt`, `android-live.txt` and `android-offline-crash-reprobe.txt` in `evaluation/.evidence/`, `shapeup/rust-core-spike/scopes/measure-report.md`, `src/__tests__/rust-report.test.ts`, `docs/baseline/rust-go-no-go.md` (in part), and `rncv-requests.log` in the two cited runs (counted again here; same result as the judge's).
- **Rests on:** 3, 5, 6.
- **Assumed:**
  - (a) For round 2: only that passage needs to change, no code. The two cited logs support this much under `/sample/`: 200 with no `Range` (playlist and segments in both runs, the whole MP4 once in the Android run), 206 for `a-b` on iOS and for `a-` on Android, and no other status or range form. Their `/__mark` lines (204) are the app's own marks, so a sentence about every line of the log has to allow for them.
  - (b) The `measure-report` check reads the report as text only (3(c)), so a green T0 will not show the new wording is true; only the next evaluation, reading it against the logs, does. A new run of `measure.sh` adds a folder; the report should keep citing the folders its figures came from.
  - (c) For Cut-List Review and Ship Sign-off, for the PO to see: outside this spike, the evaluator saw `example/` die on Android when launched with no network, inside the library's own proxy (that server code is unchanged since `df438e7`). It is not part of this bet and is not fixed here. Security and performance were not evaluated. The judge also flags a high surprise rate (8 discovered must-haves against 7 tasks). 6(d) is still open.
  - (d) Answers the first point of 6(c): the evaluator's own probes of the running apps, showing the Rust server listening on 127.0.0.1, are stored with the evaluation evidence.
- **Review first:** yes (assumptions, and a library crash found outside the spike).

### 8 · Round Close · proceed
- **Reason:** Round 2 is fit to evaluate: compared with the tree kept after round 1, only the "Byte-range answers" passage of `docs/baseline/rust-go-no-go.md` changed, and its counts match the two cited request logs line for line (iOS 16 whole-file 200, 5 `a-b` 206 and 4 marks make its 25 lines; Android 17, 2 `a-` 206 and 4 marks make its 23). `measure-report` is T0-green with a matching hash and unchanged check files, all 7 tasks are done, and type check, lint (12 warnings, no errors) and the 423 tests passed again when re-run for this entry.
- **Rejected:** `abort`: no task is unfinished, the repeated scope is not red, nothing outside the one passage changed, and no cited evidence is missing.
- **Read:** `run trace {t0/verdicts/r2-a1-t1.json,t0/trials.jsonl,results/measure-report-r2-a1.json,build/r2.md,tasks/_index.md,discovery/ledger.md,receipts/dispatch.jsonl,gates.jsonl}`, the diff of the report against `HEAD` and against the round 1 kept tree, `rncv-requests.log` in `artifacts/acceptance/20261208T142708Z-rust-ios` and `.../20261208T143614Z-rust-android`, and `result.txt` of the playback runs under `artifacts/acceptance/`.
- **Rests on:** 6, 7.
- **Assumed:**
  - (a) `yarn prepare` passed as the build note says; it was not re-run for this entry.
  - (b) For Verdict: the four scopes not repeated count as green for this round on their round 1 runs, and the round 1 app launches stand, because the report is the only file changed since they were evaluated.
  - (c) For Verdict: the T0 run does not show the new wording is true (7(b)); the counts were checked against the logs here, but grading it is the judge's. The size table printed by the round 2 T0 run equals the one in the report, whose cited folders are unchanged.
  - (d) The three tracked changes are still not committed (6(e)). 6(d) and 7(c) are still open.
- **Review first:** yes (assumptions).

### 9 · Verdict · stop
- **Reason:** Round 2 passed (78 of 78 criteria, no bugs, BUG-1 fixed), so a third round would have nothing to repair: the build loop ends with 2 of 3 rounds used and the run goes on to the QA Edge Hunt gate. The judge ran both Release apps, the measurement and the tests again this round, the five T0 files it cites match their hashes, and the tracked tree differs from `HEAD` in the same three files as before.
- **Rejected:** `loop`: there is no failed criterion or bug to send to a scope; what the judge still lists is outside the graded criteria.
- **Read:** `run trace {results/evaluate-r2.json,evaluation/EVAL-FEATURE-rust-core-spike.md,discovery/ledger.md,gates.jsonl,run-args.json,receipts/dispatch.jsonl}`, the hashes of `t0/verdicts/`, the listing of `evaluation/.evidence/r2/`, `result.txt` in `artifacts/acceptance/20261208T151335Z-rust-ios` and `.../20261208T151528Z-rust-android`, `git status`, and the Verdict rules in the plugin (`kernel/shapeup/gates.mjs`, the phase table of `skills/building/SKILL.md`).
- **Rests on:** 7, 8.
- **Assumed:**
  - (a) The judge's temporary probe changes are restored as it says. Only the tracked files were checked here, not the emulator's network or `rust/dist/evidence/test.txt`.
  - (b) For QA Edge Hunt: security, performance and integration were not graded, and nothing ran on a physical phone or on `example-expo/`.
  - (c) For Cut-List Review: one discovered must-have is still open, `cargo fmt --check` (6(d)). The other `[+]` lines of the ledger were dealt with during the run, though the ledger does not mark them.
  - (d) For Ship Sign-off, for the PO to see: the two criteria on the report's values read confidence low (they flipped from fail; the counts were also checked in 8) and four read medium. The iOS launch without the Rust library was not repeated in round 2 and rests on the round 1 run of unchanged code, and the report's own row for it says "not run", which says less than was observed. The run folders the committed report cites are under `artifacts/`, which is not committed, so they exist only in this worktree. 6(e) and 7(c) are still open.
- **Review first:** yes (assumptions).

### 10 · QA Edge Hunt · run
- **Reason:** The evaluation graded the answer table, paths leaving the folder, methods, no-gos, start failures, a second call and an offline certificate request, with probes that send one request at a time; no evidence was found for many requests at once, a client that stalls, background then foreground, kill and reopen, or network loss during playback. The server starts one thread per connection and hands every later call the first port, and the spike's result is a decision a later bet rests on, so these edges are worth one worker run while both devices are up with the Release builds installed.
- **Rejected:** `skip`: it would save one run. That the code is never merged lowers the worth of a fix, not of knowing an edge before the go/no-go is read, and no budget or device problem argues against a hunt.
- **Read:** `run trace {evaluation/EVAL-FEATURE-rust-core-spike.md,results/evaluate-r2.json (in part),discovery/ledger.md,gates.jsonl,run-args.json,receipts/dispatch.jsonl}`, the Test Surface of all six use cases in `shapeup/rust-core-spike/spec/usecases/`, the file lists and `probe.py` in `evaluation/.evidence/`, the thread and start code in `rust/src/{server.rs,lib.rs}` (by search), the test names in `rust/tests/server.rs`, the QA rule in the plugin (`kernel/shapeup/gates.mjs`) and the hunter's skill (in part). Read-only device checks: "iPhone 18 Pro Max" booted, `emulator-5554` up with airplane mode off, and on both the installed `example/` app has the same hash as the built Release app.
- **Rests on:** 7, 9.
- **Assumed:**
  - (a) A simulator or emulator may not suspend an app or take its sockets back as a phone does, so a background case that passes here says nothing about a phone.
  - (b) For the hunt: it stays on the Release builds of `example/`; a physical phone, `example-expo/` and timing figures are out of bounds; the offline-launch crash in the library's own server, the seek mark reachable without a seek and the grey button are already known; whatever it changes (network, installed app, the line of `example/ios/Podfile.lock`) is restored.
  - (c) For Cut-List Review and Ship Sign-off: a finding blocks nothing, but one that contradicts a statement in `docs/baseline/rust-go-no-go.md` has to be looked at there.
- **Review first:** yes (assumptions).

### 11 · Cut-List Review · accept-cut-list
- **Reason:** Against the baseline (the pitch's "maintainers cannot yet say"; there is no `shaping/baseline.md`) there is now a provisional answer with its limits written down, and none of the 15 cuts breaks a requirement, go criterion, no-go, invariant or Test Surface row. The four QA findings contradict no statement in the go/no-go report (closes 10(c)); in particular QA-002 does not touch its size figures, since the measured binaries still match the hashes in `measure.txt`, which records the core as found in every one.
- **Rejected:** `ship-all`: it would refuse the cuts and owe work the pitch does not ask for, on a branch that is never merged, including a library defect outside this bet. Sending the census back: its list holds every open ledger line that matters (the one about report claims with no script is answered by the report's "Not run" table), and the point in (a) below is a matter of where it is carried, not of what is cut.
- **Read:** `run trace {reports/hammer-census.json,reports/census.md,discovery/ledger.md,qa/hunt-report.md,results/hunt.json,results/evaluate-r2.json (in part),tasks/_index.md,gates.jsonl}`, criteria of the rust-core and measure-report task files, `shapeup/rust-core-spike/{shaping/shaping.md,requirements.md}`, use cases UC-01, UC-02 and UC-05, the contract and breadboard (by search), `docs/baseline/rust-go-no-go.md`, `scripts/rust/measure.sh` (in part), `measure.txt` and `environment.txt` of the measurement folder, hashes of the four measured binaries, line counts of the two cited request logs, and `git diff` of `android/src/main/java/com/cachevideo/httpServer/` between `origin/main` and `df438e7` (empty).
- **Rests on:** 3, 5, 9, 10.
- **Assumed:**
  - (a) For the PO, first: the Android crash on a launch with no network is cut from this spike only. The library's server code is the same on the local `origin/main` as in the build where it was seen, so the published library very likely has it; that was not run here. The census calls a fix on `main` "proposed", I found no filed item for it, and its carry-forward list leaves it out. The ship report should name it as owed outside this run.
  - (b) Several cuts are acceptable only because the spike code never reaches users (RH5): QA-001, QA-003, formatting, bad-certificate refusal in an app, `example-expo/`. They are open again if this code is reused. From my own knowledge, not from a file or a run: other apps on an Android device can reach a loopback port, so "loopback only" does not make QA-003 harmless in a real core.
  - (c) QA-002 does mean `measure.sh` exiting 0 is no proof of a good build, against its own header comment; whoever repeats the measurement has to read the table and the "inside the measured binaries" lines.
  - (d) For Ship Sign-off: the graded report and the two changed scripts are still not committed (6(e)), so the report at `HEAD` is not the one that was evaluated.
- **Review first:** yes (assumptions, and a library crash that no filed item carries).

### 4 · Wiring Review · proceed
- **Reason:** All six use cases have a row with one engine, seam, entry point and affordance, each engine file exists, and the JavaScript, iOS and Android seams of UC-01 to UC-04 match the source; the breadboard's UI affordances (U1, U5, U6, U7, U9) all appear. UC-05 and UC-06 have no library entry point, which the map states as a deviation and which fits a script and a document. Two wordings are loose but change nothing built: UC-01's engine names the crate root (the server and certificate code are `server.rs` and `certificate.rs`, the C and JNI entry points `ios.rs` and `android.rs`), and the map says `example/src/App.tsx` calls the export, while the call comes from `example/src/components/RustSpike.tsx`, which `App.tsx` mounts.
- **Rejected:** `abort`: no use case lacks a seam or an entry point, and the two loose wordings are not worth sending the plan back for.
- **Read:** `shapeup/rust-core-spike/{wiring-map.md,requirements.md,scope-board.md,scopes/}`, `shapeup/rust-core-spike/spec/` (index, domain model, behaviour, contract, all six use cases), the staged breadboard, `src/{index.tsx,Libs/rustSpike.ts,NativeCacheVideoHttpProxy.ts}`, `example/src/{App.tsx,components/RustSpike.tsx}`, the `rustSpikeStart` code in `ios/CacheVideoHttpProxy.mm` and the Android sources, the exported symbols in `rust/src/`, and the Rust lines of the podspec and `android/build.gradle`.
- **Rests on:** 3.
- **Assumed:** nothing new. The seams were read in source, not built or run here; 3(a) still stands.
- **Review first:** no.

## Learning

Two rules were on probation, and every build order of this run loaded both.

- `te-a29d8ceb` (write a report claim only when a stored observation backs it; aimed at a second
  round): the run needed a second round anyway, for a report sentence its cited logs contradicted, so
  the review retires it at the close and files it as a defect.
- `te-e1fd52a1` (keep Android build output out of lint; aimed at a second attempt): waits for a base
  rate. Its class has not happened in the earlier runs seen, so no run can yet promote or expire it.

## Outcome

- **Verdict:** pass. Round 1 failed (76 of 78 criteria, one bug in the go/no-go report); round 2
  passed (78 of 78, no bugs).
- **Rounds:** 2 used and 2 judged, of 3.
- **Tasks:** 7 of 7 planned done.
- **Graded:** spec conformance, test-driven surface, completeness, test surface conformance.
  **Not graded:** security, performance, integration.
- **QA:** ran after the pass, 10 of 10 charters, 4 findings, no verdict. Three charters ran on both
  Release apps; the others ran on one platform, on `measure.sh`, or on the built library under a test
  harness. Not hunted on iOS: a certificate host that drops packets, repeated button presses, and the
  listening socket after a long suspension. (Corrected after the sign-off, which noted it.)
- **Models:** the launch record asked for `sonnet` for exec, eval and qa. The dispatch receipts name
  `claude-sonnet-5-5` for all 10 dispatches. No difference.
- **The go/no-go:** **go (provisional)**. Size added per processor type is 626136 to 1256448 bytes,
  under the 3145728 byte limit.

## Verification

| Scope | Fixtures passed | Regressions | Trials | Last status |
|---|---|---|---|---|
| rust-core | 4 of 4 | none | 1 | kept, green |
| bridge-screen | 2 of 2 | none | 1 | kept, green |
| ios-playback | 1 of 1 | none | 1 | kept, green |
| android-playback | 1 of 1 | none | 1 | kept, green |
| measure-report | 2 of 2 | none | 2 | kept, green |

Build probe `yarn prepare` exited 0 in both rounds, with `yarn typecheck` at 0, `yarn lint` at 0
errors and 12 warnings, and 423 of 423 Jest tests passing.

Devices: iPhone 18 Pro Max simulator, iOS 27.0; `Pixel_6_Pro` emulator, API 36, arm64-v8a, 16 KB
pages. The observations are in `artifacts/`, which is not committed.

## Requirements

| Clause | Source | Covering criterion | Verdict |
|---|---|---|---|
| REQ-2 plays and seeks on iOS | pitch R2 | UC-03 steps 3 and 4 | pass |
| REQ-9 plays and seeks on Android | pitch R2 | UC-04 steps 3 and 4 | pass |
| REQ-10 served by a Rust core started from the library | pitch R2 | UC-02 steps, UC-03, UC-04 | pass |
| REQ-3 size per processor type | pitch R3 | UC-05 steps 2 and 3 | pass |
| REQ-4 byte-range results | pitch R4 | UC-01 step 2 and error cases | pass |
| REQ-11 16 KB page results | pitch R4 | UC-04 step 1, UC-05 step 5 | pass |
| REQ-12 certificate results | pitch R4 | UC-01 step 3, UC-04 step 2 | pass |
| REQ-5 written provisional go/no-go | pitch R5 | UC-06 steps 1 and 3 | pass |
| REQ-13 playback criterion applied | pitch go criteria | UC-06 step 2 | pass |
| REQ-14 checks criterion applied | pitch go criteria | UC-06 step 2 | pass |
| REQ-15 3 MB criterion applied | pitch go criteria | UC-05 steps 3 and 4, UC-06 step 2 | pass |

## The cut list and the known gaps

Accepted at Cut-List Review. No item was ship-blocking, so none was overridden. The baseline was
approximate: the pitch's problem statement, as no baseline file exists.

**Outside this spike, to fix on `main`**

- Android: `sendResponse(): Status can't be null` kills the app on a launch with no network (seen 2 of
  2 launches). Likely cause, from reading code and not reproduced separately:
  `android/src/main/java/com/cachevideo/httpServer/Server.kt` looks up a status the server library
  does not have, probably the 502 sent by `src/ProxyCacheManager.ts`. A follow-up task was proposed to
  the maintainer; it is not filed in a tracker.
- `scripts/acceptance/release-cells.sh` and the device table of the stack profile launch with `monkey`
  without `--pct-syskeys 0`, which starts nothing on an emulator without hardware keys.

**Reopen if this spike code is ever reused**

- QA-001: local playback waits for the certificate request to end (seen on Android).
- QA-003: the Rust server sets no cap on held connections and no time limit on sending. Loopback is
  not private to one app on Android, so this matters for a real core.
- Refusal of a bad certificate was never run inside an app, on either platform.
- `example-expo/` was not built; on Android it likely cannot resolve the certificate verifier.
- `cargo fmt --check` fails on six files under `rust/`.

**Checks that can pass over a real fault**

- QA-002: `measure.sh` exits 0 over a damaged or core-less build; read its table, not its exit code.
- The `seek-ok` mark can be reached without a seek.
- The screen check crops an area holding both players.
- The report test reads text only, not the cited evidence.
- QA-004: the request log carries earlier launches and stops silently if its file is deleted.

**Small**

- Android: the first status line sits under the status bar; the spike button keeps a disabled look.
- `yarn lint` can fail after an iOS build, because the ignore list omits the build folders.
- CocoaPods other than 1.17.0 rewrites one line of `example/ios/Podfile.lock` on each iOS run.
- `HANDOFF.md` of this feature still describes the earlier machine's state.

## What did not finish

No planned task is unfinished. Not run: physical phones, `example-expo/`, the oldest supported Android
and iOS, any processor type other than arm64-v8a at run time, and the iOS launch without the Rust
library in round 2 (it rests on round 1, over unchanged code).

At the time of this report the evaluated `docs/baseline/rust-go-no-go.md`, `scripts/rust/measure.sh`
and `scripts/rust/play-android.sh` are not committed, and the evidence folders the report cites exist
only in the working copy that made them.
