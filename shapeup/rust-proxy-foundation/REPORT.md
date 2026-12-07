Shipped over a FAIL verdict, with the cut list below.

# Ship report — Safe proxy and proof (Rust programme, pitch 1)

**Status:** BUILT & VERIFIED — deploy pending. Version 0.5.2 is built, and the tests and compile pass. It has not been published to npm. The loop never publishes. Stack rule LIBRARY-08 must be checked by a person first: Release builds of `example/` and `example-expo/`, on iOS and on Android, launched and observed.

## Decision log

Entries marked "Review first: yes" are listed first. The rest follow in order.

### 1 · Intake & Config · proceed
- **Reason:** The settings fit the pitch. Rounds=4 and attempt_budget=5 suit a ~6-week appetite, and sonnet is at the model floor for exec and eval. R0-R5 (the quick fixes and the release) are code, test and lint work in a library archetype with a `yarn prepare` build probe, so an unattended run can do them. R6-R8 (phone baseline, Rust on two phones, go/no-go) need physical devices and a Rust toolchain. No launch probe exists, so those cannot be proven unattended. They must be reported as not accepted or not verified, never as passed. Defaults were used: models sonnet, lens standard, eval dims auto. There is no knowledge base to load.
- **Rejected:** `abort` — most of the pitch (R0-R5) is buildable and verifiable by lint, typecheck and test. Ending the run over the device-bound parts would throw away work that can ship.
- **Read:** the run trace intake.md, shapeup/rust-proxy-foundation/project-profile.md (decision-log.md did not exist: first gate).
- **Rests on:** nothing.
- **Assumed:** that later gates and the evaluator will treat R6-R8 and LIBRARY-08 device cells as "not accepted" with a reason, not as failures of the run. The Rust toolchain is absent on this machine, per the pitch.
- **Review first:** yes. The run cannot deliver R6-R8 or the go/no-go unattended, so the shipped result is likely partial.

### 3 · Wiring Review · proceed
- **Reason:** All 9 use cases have a wiring row, and UC-01 to UC-04 and UC-06 have an engine, seam, entry call site and affordance that resolve inside the release checkout. The Deviations section states the exceptions. UC-05 and UC-09 deliver a manifest field and a document, which the pitch defines as non-code. UC-07 and UC-08 attach on a side branch that is never published (pitch A6, breadboard line 120: `package.json` publishes `android/` and `ios/`, so merging would ship the spike). Their engines must stay out of the release checkout, so a reachability check on this tree is expected to find no file for them. That is intended, and it matches the "not accepted" treatment from entries 1 and 2.
- **Rejected:** `abort` — nothing is unwired by mistake. Returning findings would ask the loop to create spike files in the release tree, which would break A6.
- **Read:** decision-log.md, wiring-map.md, spec/usecases/_index.md, project-profile.md, shaping/shaping.md and breadboard.md (A6 lines only).
- **Rests on:** entries 1 and 2.
- **Assumed:** that later steps (Board Review, the evaluator) will grade UC-07 and UC-08 as not accepted, not as FAIL on missing engine files. Also that scopes for them are doc or procedure only, so the write fence is not asked to cover spike paths.
- **Review first:** yes. The shipped result will have no code for the Rust spike (UC-07 and UC-08).

### 4 · Board Review · proceed
- **Reason:** Seven scopes with disjoint substrates; every use case maps to a scope, and the REQ to criterion table grades or claims each REQ-0 to REQ-27. The Places with UI (P1, P4, P5, P6) are screens, none deferred. On the question of `rust-spike` (UC-07, UC-08; REQ-7, 18, 19, 27): the run does not build it. It stays on the board with empty substrate and fixtures TBD, and is never dispatched. No Rust toolchain or phones exist here and the spike must stay off the published tree (A6, REQ-27), so no honest fixture can exist. It goes to the Cut-List Review as NOT ACCEPTED with that reason, never as passed, and its use cases are graded not-run, not FAIL on missing files. `go-no-go-report` is built as the document skeleton, and its spike section must read "no decision: spike not run". Its dependency on `rust-spike` counts as met by that recorded non-run. `baseline-timing` also reports "not measured" for numbers that need phones. This follows entries 1 to 3.
- **Rejected:** `abort` — six scopes (R0 to R5, the baseline procedure, the report skeleton) are buildable and checkable here. Sending the plan back to cover the spike would put Rust files into the release checkout and break REQ-27.
- **Read:** decision-log.md, scope-board.md, scopes/*.md (rust-spike and go-no-go-report in full, the rest by their front matter), spec/usecases/_index.md, working/req-ac-table.md. I did not open shaping.md, breadboard.md or ux-behavior.md; I relied on the loop's statement about the Places and on entries 1 to 3.
- **Rests on:** entries 1, 2, 3.
- **Assumed:** that the build step skips a TBD-fixture scope and treats its dependants as unblocked. The iOS fixture proves compilation only, as the loop said. The Places and ux-behavior.md are as the loop stated.
- **Review first:** yes. The shipped result has no Rust spike and no go/no-go decision, and that choice changes what ships.

### 5 · Round Close · proceed
- **Reason:** The board has 14 tasks. 12 are done, and the 2 ready ones are the rust-spike tasks (a board task, a board task), which entry 4 decided not to build. The latest T0 trial of every built scope is green (native-proxy, safe-file-names, bridge-dispatch, baseline-timing, go-no-go-report, and patch-release on attempt 2). The build probe `yarn prepare` exited 0. The work is fit to evaluate.
- **Rejected:** `abort` — nothing is broken; the unfinished tasks are the spike that entry 4 already put on the not-accepted list.
- **Read:** decision-log.md, t0/trials.jsonl, t0/verdicts (headers), tasks/*.md statuses, build/r1.md, discovery/ledger.md.
- **Rests on:** entries 1 to 4.
- **Assumed:** that the green verdicts are fully green, as the block says. I did not open every verdict body. Evidence is mostly jest, lint and typecheck. iOS and Android native changes were checked by compile and inspection only. Release builds on both host apps were not run (LIBRARY-08), so the evaluator should grade those cells not accepted, not passed. The ledger also notes one flaky jest run that was not identified.
- **Review first:** yes. The round closes with the spike tasks unbuilt, and none of the four host-app cells have a device pass.

### 6 · Verdict · loop
- **Reason:** The verdict is FAIL (27 PASS, 8 FAIL) with 3 of 4 rounds left, so round 2 runs. Only two bugs can be closed by a builder inside a substrate that exists. Round 2 builds exactly those scopes: `patch-release` for BUG-1 (add `!**/__mock__` and `!**/*.test.*` to package.json `files`; re-run `npm pack --dry-run`), and `safe-file-names` for BUG-4 (record real 0.5.1 file names so the equivalence test no longer compares new code to itself). BUG-1 is high and touches a published-package rule (LIBRARY-07), so it is the main reason to loop. Scopes that are already green and have no fixable bug (`bridge-dispatch`, `baseline-timing`, `go-no-go-report`) are not rebuilt. `native-proxy` is not rebuilt either: BUG-2 and BUG-5 need a simulator launch and a second device, which no edit can supply.
- **Carried, not looped on:** BUG-2 (iOS stop->503 observed only as a compile), BUG-5 (UC-01 TS-NOGO-01 second device) and BUG-3 (UC-07/UC-08, `rust-spike`, five rows) stay FAIL as "not accepted" with their reasons. They go to the Cut-List Review as not accepted, never as passed (entries 1, 2, 4). If the loop can run a simulator launch for BUG-2 in round 2 by hand and record it as evidence, that is welcome. Without it, round 2 must not re-dispatch `native-proxy` or `rust-spike` just to retry, and the budget is not spent on them.
- **Rejected:** `stop` — it would give up a cheap fix for a high-severity packaging bug and a low-cost test fix while 3 rounds remain. The remaining FAILs are structural and will not change by looping, so round 2 should be short. If round 2 fixes BUG-1 and BUG-4, the only FAILs left should be the carried device and spike rows. The Verdict gate at that point must read them as the carried not-accepted set and not loop a third time on them.
- **Read:** decision-log.md, run-args.json, evaluation/EVAL-FEATURE-rust-proxy-foundation.md. I did not open results/evaluate-r1.json; the eval markdown and the loop's block gave the same bugs.
- **Rests on:** entries 1, 2, 4, 5.
- **Assumed:** that fixing BUG-1 and BUG-4 stays inside the `patch-release` and `safe-file-names` substrates (the block says so). That the evaluator can grade the carried rows as the same not-accepted set in round 2 without needing new evidence.
- **Review first:** yes. The run will likely end with FAIL rows on devices and the spike carried as not accepted, which changes what ships.

### 8 · Verdict · stop
- **Reason:** The round 2 verdict is FAIL, but every remaining FAIL row is in the set entry 6 carried as not accepted: BUG-2 (iOS stop->503 needs a simulator or device launch), BUG-5 (UC-01 TS-NOGO-01 needs a second device) and BUG-3 (five rust-spike rows, scope not built by decision at entry 4). The buildable bugs are closed: BUG-1, BUG-4 and BUG-6 were fixed and re-graded PASS, with all six T0 artifacts re-hashed. No edit inside an existing substrate can close the three left, so another round would spend budget on retries, which entry 6 said not to do. Stopping sends the run to the Cut-List Review, where these rows are cut as not accepted on evidence.
- **Rejected:** `loop` — 2 rounds remain, but the evaluator's refuted list is empty and no open bug is buildable here. A third round could only re-run the same fixtures and reach the same verdict.
- **Read:** decision-log.md, evaluation/EVAL-FEATURE-rust-proxy-foundation.md, run-args.json. I did not open results/evaluate-r2.json; the eval markdown and the loop's block agree on the bugs.
- **Rests on:** entries 1, 2, 4, 5, 6, 7.
- **Assumed:** that the evaluator's BUG-4 PASS is sound, although it did not re-derive the 0.5.1 literals against a 0.5.1 checkout. The census should note that as a weakness. I also assumed the kernel accepts `stop` on a FAIL verdict.
- **Review first:** yes. The run ends its build loop with FAIL rows (iOS stop->503, second-device no-go, the whole Rust spike). The shipped result has no spike, no go/no-go decision and no device-verified host-app cells (LIBRARY-08).

### 9 · Cut-List Review · accept-cut-list
- **Baseline (written before reading the census verdict):** the baseline is approximate. There is no shaping/baseline.md, so I used the pitch problem statement: 0.5.1 is reachable from other devices, announces itself by Bonjour, leaves some requests hanging, and names cache files after raw addresses. The Rust question was unanswered. Against that, a build that fixes the proxy half and leaves the device and spike items open is better than 0.5.1 and not worse on anything.
- **Reason:** The census has no ship-blocking item and no tripped breaker. Every cut (C1-C10) is a device observation, the Rust spike or the go/no-go decision, or a minor note. Entries 1-4 and 6-8 already put these on the not-accepted list, and no edit inside this checkout can close them. The A1-A4 fixes are shown by tests, compile and the packaging check, and the ledger shows BUG-1, BUG-4 and BUG-6 fixed and re-graded. Accepting the list sends the carried items on as raw ideas, with the reason on record.
- **Rejected:** `ship-all` - it would ship the cut items as if done. The spike has no code and no decision, and the iOS stop->503, second-device and LIBRARY-08 Release cells have no device evidence. Nothing here says they are met.
- **Read:** decision-log.md, reports/hammer-census.md, discovery/ledger.md. I did not open hammer-census.json or results/evaluate-r2.json; the census markdown states the 28 PASS / 7 FAIL count and the empty ship-blocking list.
- **Rests on:** entries 1, 2, 4, 6, 7, 8.
- **Assumed:** that the census markdown matches its JSON and the evaluation (28 PASS, 7 FAIL, the 7 being the carried set). That C9 (0.5.1 literal names not re-derived by the evaluator) is minor.
- **Review first:** yes. The choice changes what ships: no Rust spike, no go/no-go decision, no phone baseline numbers, and no Release-build device pass of both host apps (LIBRARY-08). That last one must be done by a person before npm publish.
### 2 · Orient Review · proceed
- **Reason:** The orient worker spiked the riskiest area (Rust on real phones) and found it cannot be resolved here: no Rust toolchain and no physical iPhone or Android phone. A1-A4 are mapped to file:line and are buildable on this machine, using the simulator and the AVD. The unresolved on-device claims (R6-R8) block nothing that mapping needs. They match what Intake already recorded, so the plan must carry them as not accepted, never as passed.
- **Rejected:** `abort` — R0-R5 are mapped and buildable, and the hardware gap was already known and accepted at Intake.
- **Read:** decision-log.md, orient/code-surface.md, orient/hill-signal.md, orient/spike-rust-toolchain-feasibility.md, orient/discovered-seed.md, results/orient.json, shaping/breadboard.md (first part).
- **Rests on:** entry 1.
- **Assumed:** that the open items (GCDWebServer behaviour for unregistered methods, example-app timing UI, which tests pin the raw-URL fallback) will be settled during planning or build. The orient worker did not settle them. A5 and A6 sit uphill or at the bottom of the hill, and the plan should keep them as side or manual tasks.
- **Review first:** no.

### 7 · Round Close · proceed
- **Reason:** Round 2 built the three scopes it named. The latest T0 trial of each is kept and fully green: safe-file-names 1/1, patch-release 4/4 (attempt 2; the red attempt-1 trial was caused by BUG-6 and was reverted), bridge-dispatch 1/1. `yarn prepare` exited 0. The board shows 12 of 14 tasks done, and the 2 ready ones are the rust-spike tasks that entry 4 decided not to build. The work is fit for evaluation.
- **Rejected:** `abort` — nothing is broken. The unfinished tasks are the known not-accepted spike, and BUG-2, BUG-5 and BUG-3 are carried to the Cut-List Review as not accepted, as entry 6 decided.
- **Read:** decision-log.md, t0/trials.jsonl (round-2 rows), build/r2.md, discovery/ledger.md. I did not open the verdict bodies.
- **Rests on:** entries 4, 5, 6.
- **Assumed:** that the block and the trial rows are accurate. The block says patch-release attempt 2 is a T0 re-run of the same tree, which the rows are consistent with. Release builds on the host apps (LIBRARY-08) were still not run, so the evaluator should grade those cells not accepted.
- **Review first:** no.


## Learning

The knowledge base had no rules for this project, so none were on probation and no order loaded any. Each dispatch receipt shows an empty load set. The close will add this run to the cross-run index. Any lesson is decided at the Retro Ownership gate.

## Outcome

- **Verdict:** FAIL in round 2 of 4. Two rounds were built and both were judged. Round 2 had 35 criteria: 28 PASS and 7 FAIL. All 7 FAILs need a device, a phone or the Rust toolchain. Of the six bugs filed, three were fixed in round 2: mocks and tests were shipped in the package, the 0.5.1 literals were missing, and one test was flaky. Three were carried: iOS stop answering 503, the second-device check, and the Rust spike.
- **Tasks:** 12 of 14 done. The 2 not done are the Rust spike tasks, which were not built by decision at Board Review.
- **QA:** did not run. No hunt was owed because no round passed.
- **Models:** the launch record asked for sonnet for exec, eval and qa. All 13 dispatch receipts name claude-sonnet-5-5 as the model that ran: orient, 10 task-executor attempts and 2 evaluations. The requested and actual models match.
- **Dimensions evaluated:** spec conformance and Test Surface conformance, with T0 cited for all 6 built scopes. Also checked: unit tests (31 suites, 364 Jest tests pass in the evaluator's round 2 run), Android JVM ServerTest (8 of 8 pass), the iOS compile, lint (0 errors), typecheck, `yarn prepare` and `npm pack --dry-run`.
- **Dimensions not evaluated:**
  - running host apps on a simulator or device (LIBRARY-08, all four cells)
  - a second device on the network
  - the iOS Local Network prompt
  - iOS stop answering 503 at runtime
  - performance numbers
  - the Rust spike

## Verification

One row per scope, from its latest T0 trial.

| Scope | Fixtures passed | Regressions | Trials | Last status |
|---|---|---|---|---|
| native-proxy | 2 / 2 | none | 3 | round 1, attempt 1: kept, green |
| safe-file-names | 1 / 1 | none | 4 | round 2, attempt 1: kept, green |
| bridge-dispatch | 1 / 1 | none | 4 | round 2, attempt 1: kept, green |
| baseline-timing | 3 / 3 | none | 2 | round 1, attempt 1: kept, green |
| go-no-go-report | 1 / 1 | none | 2 | round 1, attempt 1: kept, green |
| patch-release | 4 / 4 | none | 7 | round 2, attempt 2: kept, green |
| rust-spike | — | — | 0 | not built (Board Review decision); carried |

## Requirements

This table is a projection from the round 2 criteria, by use case. It is not a verdict and blocks nothing.

| REQ | Source | Covering criterion | Verdict |
|---|---|---|---|
| REQ-0 | R0 | UC-01 TS-INV-01 / TS-NOGO-01 | PASS by test (loopback bind); second-device check FAIL (not observed) |
| REQ-1 | R1 | UC-01 TS-INV-02 | PASS |
| REQ-9 | R1 | UC-01 TS-INV-02 | PASS for no Bonjour; the prompt itself was never observed on a phone |
| REQ-2 | R2 | UC-02 TS-INV-01 | PASS |
| REQ-10 | R2 | UC-02 TS-INV-02 | PASS |
| REQ-11 | R2 | UC-02 TS-INV-03 | PASS |
| REQ-3 | R3 | UC-02 TS-ERR-METHOD_NOT_ALLOWED, UC-03 TS-INV-01 | PASS |
| REQ-12 | R3 | UC-03 TS-ERR-NO_HANDLER | PASS |
| REQ-4 | R4 | UC-04 TS-INV-01 | PASS |
| REQ-13 | R4 | UC-04 TS-INV-02 | PASS |
| REQ-5 | R5 | UC-05 TS-INV-01 | PASS |
| REQ-14 | R5 | UC-04 TS-INV-03, TS-INV-04 | PASS |
| REQ-15 | R5 | UC-05 steps 1–2 | PASS (0.5.2 built; not published) |
| REQ-6 | R6 | UC-06 TS-NOGO-01 | not delivered: numbers not measured, no real phones |
| REQ-16 | R6 | UC-06 TS-NOGO-01 | not delivered: same reason |
| REQ-17 | R6 | UC-06 TS-NOGO-01 | not delivered: same reason |
| REQ-7 | R7 | UC-07 TS-INV-01, TS-INV-02 | FAIL: spike not built |
| REQ-18 | R7 | UC-07 TS-ERR-RUST_START_FAILED | FAIL: spike not built |
| REQ-8 | R8 | UC-09 TS-INV-01 | PASS on the skeleton; there is no decision yet |
| REQ-19 | R8 | UC-08 TS-INV-01, TS-ERR-CERT_CHECK_FAILED | FAIL: spike not built |
| REQ-20 | A1 | UC-01 TS-INV-03 | PASS |
| REQ-21 | A2 | UC-02 TS-ERR-METHOD_NOT_ALLOWED, TS-REQ-method-HEAD | PASS |
| REQ-22 | A2 | UC-03 TS-INV-01, TS-INV-03 | PASS |
| REQ-23 | A2 | UC-02 TS-INV-04 / TS-ERR-SERVER_STOPPED | Android PASS; iOS FAIL (compiled, not observed) |
| REQ-24 | A3 | UC-04 TS-ERR-KEY_NOT_DERIVED | PASS |
| REQ-25 | A3 | UC-04 TS-INV-01..04 | PASS |
| REQ-26 | A5 | UC-06 TS-INV-01, TS-INV-02 | PASS |
| REQ-27 | A6 | UC-05 TS-INV-02 | PASS for "nothing from the spike in the package"; the side branch does not exist |

**Requirements:** 28 registered. 20 PASS, 2 partial (REQ-0, REQ-23), 3 FAIL (REQ-7, REQ-18, REQ-19), 3 not delivered (REQ-6, REQ-16, REQ-17). REQ-8 passes as a skeleton without a decision.

## Cut list and known gaps

The Cut-List Review accepted every cut below. No ship-blocking item was overridden.

- **C5 — Rust spike (REQ-7, REQ-18, REQ-19):** not built. It needs the Rust toolchain, real phones and a side branch. Carried to the next cycle.
- **C6 — go/no-go decision (REQ-8):** the report skeleton says "no decision: spike not run". Carried.
- **C4 — baseline numbers (REQ-6, REQ-16, REQ-17):** the procedure and the timing check in the example app are shipped. Every cell says "not measured". Carried.
- **C1 — REQ-0:** no request from a second device was attempted. This is a manual check before publish.
- **C2 — REQ-9:** the iOS Local Network prompt was not observed on a phone. This is a manual check.
- **C3 — REQ-23, iOS:** stop answering waiting requests with 503 is compiled but not observed. This is a manual check on the simulator.
- **C7 — LIBRARY-08:** Release builds of both host apps on both platforms were not run. **Required before npm publish.**
- **C8 — timing check:** the HIT readout has never been observed.
- **C9 — 0.5.1 file-name literals:** the test pins them from the 0.5.1 source. The evaluator did not derive them a second time.
- **C10 — custom cache keys:** a custom key that contains `..` anywhere is hashed. This is stricter than hashing only a `..` path segment, so a few safe custom names download again once.

## What did not finish

- **UC-07 PlayFromRustCore and UC-08 SpikeMeasurements:** both spike tasks are still ready and were never started.
- **UC-09 GoNoGoReport:** the skeleton is shipped, but there is no decision content.
- **UC-06 RunTimingBaseline:** the procedure is shipped; the measurements are not.
