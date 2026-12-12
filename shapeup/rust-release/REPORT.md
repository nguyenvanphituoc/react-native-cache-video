# Ship report: rust-release (pitch 3)

**BUILT & VERIFIED on virtual devices — deploy pending.** A ship is not a pass: this run passed its evaluation in round 1, and ships with the cut list and known gaps below. Nothing was merged, tagged, released or published.

## Decision log

Entries marked "Review first: yes" come first.

## 1 · question · Intake & Config (settings nothing named) · keep the defaults (3 rounds, 5 attempts, sonnet)
- **Reason:** The launch record and the receipt already carry 3 rounds, 5 attempts per slice and sonnet for exec, eval and qa. Sonnet meets the model floor, and keeping the record changes the least; the previous Rust pitch passed in its third round.
- **Rejected:** a fourth round (the previous run was allowed four and used three, and a spent budget goes to the cut list, so nothing green is lost); a stronger model (nothing names one); fewer rounds (the same run needed all three).
- **Read:** run-args.json, receipt.json, shapeup/rust-playback/REPORT.md.
- **Rests on:** nothing.
- **Assumed:** nobody wanted other values; no file or message names rounds, attempts or models for this pitch. This pitch is wider than the previous one (packaging, pipeline, security test, comparison), so 3 rounds may be tight.
- **Review first:** yes

## 2 · Intake & Config · proceed
- **Reason:** The staged intake is byte-identical to the working pitch, the project profile fits it (library, `yarn prepare`, TypeScript and Rust round checks, virtual devices only, nothing published), the previous pitch passed 138 of 138 criteria, and the Rust targets and virtual devices needed to start are present.
- **Rejected:** `abort` — nothing in the settings, profile or entry condition stops the run; the missing system versions have a written answer in the pitch (reported not accepted).
- **Read:** run-args.json, receipt.json, gates.jsonl, intake.md, breadboard.md; shapeup/rust-release/project-profile.md and the uncommitted diff of shaping/; shapeup/rust-playback/REPORT.md; android/gradle.properties, the podspec, the installed simulator runtimes and Android virtual devices.
- **Rests on:** 1.
- **Assumed:** (a) The pitch's "At betting" section is the maintainer's bet. The loop relayed the chat instruction (test on virtual devices only, ship the next pitches); I did not see it myself, and the pitch edits that record it are uncommitted. (b) The narrowing of R3 and R5 to virtual devices follows from that instruction; R4 by an agent that did not write the code is a proposal the maintainer has not confirmed. (c) "Ship" does not include merging, tagging, releasing or publishing, as the pitch says.
- **For later gates:** only an iOS 27.0 runtime and Android 36.1 virtual devices are installed, while the library supports iOS 15.1 and Android API 24. The "oldest supported system" half of R2 must be reported not accepted on both platforms; nothing is to be downloaded. Real phones and a security test by a person stay open. Device runs go one at a time.
- **Review first:** yes

## 3 · question · Build, slice S1 (the unguarded `rustStart` server) · (a) guard it: amend the plan, second S1 attempt
- **Reason:** R0 says another app cannot use the proxy to fetch an address, and while the `rustStart` server runs it does exactly that, so this is inside REQ-1 and not new scope. The repair is also needed anyway: after attempt 1, both host apps' source picker is answered 403 with Rust playback on, because it sends no secret.
- **Rejected:** (b) remove `rustStart` — changes a method of the published native module spec and the certificate check, the bad-values probe and REQ-4.5 rest on it; more to change and harder to undo. (c) record and leave — leaves the gap the pitch exists to close (it rejected "release first and protect later"), and leaves the picker showing 403.
- **Amendment:** S1 gains `example/src/components/SourcePicker.tsx` and `example-expo/src/components/SourcePicker.tsx`; new case REQ-1.6 (invalid), proved by `cargo test --manifest-path rust/Cargo.toml --test secret`. The signature of `rustStart` does not change; REQ-12's no-argument crash stays with S3.
- **Read:** results/S1-r1-a1.json, shapeup/rust-release/plan.md, shaping/shaping.md, rust/src/lib.rs, rust/src/ios.rs, rust/tests/secret.rs (head), scripts/rust/stop-check.sh (certificate section, by search), both SourcePicker.tsx, ios/CacheVideoHttpProxy.mm and CacheVideoHttpProxyModule.kt (Rust methods), example/src/components/BadValues.ts, scripts/rust/build.sh (symbol check, by search).
- **Rests on:** 2.
- **Assumed:** (a) no consumer relies on calling `rustStart` and then asking its server without a secret: the library never calls it and it is not exported from the package root, but it is in the native module spec, so the release notes (REQ-10) should say it now needs the secret. (b) The cargo case proves the core entry point only; that the iOS and Android modules call the guarded one is shown on devices by the certificate check (REQ-6.1, REQ-6.2), not by this case.
- **Review first:** yes

## 4 · question · Build, slice S2 (intermittent revocation-list test) · yes: widen S2 with the two files
- **Reason:** `cargo test` is a round check and the revocation check ships in the core, so an intermittent failure there is inside the pitch and can turn any round red. No slice owns either file and S2 is the next order in the core, so two names added to one row is the smallest change, with no collision.
- **Rejected:** a new slice (more plan for a two-line repair, and it would own no requirement); amending S1 (its subject is the secret, and its order is answered); leaving it and rerunning on failure (a check that passes on retry proves nothing, and the cause may also make a device refuse a good certificate when a list server resets the connection).
- **Amendment:** S2 files gain `rust/src/revocation.rs` and `rust/tests/origin_tls.rs`. No new requirement or case: expected behaviour does not change.
- **Limits for the order:** in `fetch`, only how the request is sent; in the test, only that `list_server` reads the whole request head. No assertion, retry, ignore or timeout is changed to get green, and what is refused stays the same. S2's private-origin rule is not extended to the list address by this decision.
- **Read:** results/S1-r1-a2.json, shapeup/rust-release/plan.md, rust/src/revocation.rs (`fetch`), rust/tests/origin_tls.rs (`list_server` and the revocation tests), git log of both files.
- **Rests on:** 2.
- **Assumed:** (a) the cause is the split request meeting a single read, which resets the connection; it fits the code and the error but nobody has confirmed it, so the order must show repeated clean runs. (b) The loop's reproduction (1 of 8) and the builder's (4 of 6) are as reported; I did not rerun them. (c) The list address comes from a certificate the origin presents, not from the app's request, so REQ-2 ("private or loopback origin") does not name it; whether it should be limited is a question for the security test (S8).
- **Review first:** yes

## 5 · Retro Ownership · skip
- **Baseline:** nothing to file. The only second attempt (S1) followed a gap found while building and a plan amendment (entry 3), and the intermittent test (entry 4) was seen in this run and already has its repair in S2's file list; neither is a rule a later worker could be held to.
- **Reason:** The reflector proposed no candidate, and `kb evidence` lists class attempt.ge2 with attempts_cost 0 and no citable row.
- **Rejected:** `file` — no candidate stands, so there is nothing to give an owner.
- **Read:** learning/candidates.json, decision-log.md, gates.jsonl, the output of `kb evidence`.
- **Rests on:** 3, 4.
- **Assumed:** the run is being closed as aborted because the user asked to run again after the plugin moved from 8.0.0 to 8.1.0, as the loop reports; I did not see that message, and no file I read states it. The abort is not a verdict on the work built so far.
- **Review first:** yes

## 6 · Intake & Config · proceed
- **Reason:** New run rust-release-20261211T173954Z-5ebff14d replaces the one closed as aborted for the plugin move to 8.1.0. The staged intake and breadboard are byte-identical to the working pitch, the intake digest matches the receipt, and the settings are the ones entry 1 chose (3 rounds, 5 attempts, sonnet), with a profile that fits (library, `yarn prepare`, TypeScript and Rust round checks).
- **Rejected:** `abort` — nothing in the settings, profile or entry condition stops the run; cargo, the iOS and Android Rust targets, an iOS 27.0 runtime and Android 36.1 virtual devices are present.
- **Read:** decision-log.md; run-args.json, receipt.json, gates.jsonl, intake.md, breadboard.md, , archive/*/close.json; shapeup/rust-release/project-profile.md, plan.md, shaping/; git status; android/gradle.properties, the podspec, installed targets, runtimes and virtual devices.
- **Rests on:** 1, 2, 3, 4.
- **Assumed:** (a) the user asked to rerun on 8.1.0, as the loop quotes and the old run's close record states; I did not see the message. (b) Entry 2's assumptions about the bet and virtual devices still stand. (c) The uncommitted work of the old run's S1 stays in the tree; I did not review the code.
- **For later gates:** the work already in the tree is not evidence in this run: S1 needs its own order and T0 result here.  still holds the old run's trial rows and verdicts (run id c9bf54a4), and nothing may cite them for this run. plan.md already carries the amendments of entries 3 and 4. Oldest supported systems are still not installed and are reported not accepted; device runs go one at a time; nothing is merged, tagged or published.
- **Review first:** yes

## 7 · question · Plan (R0 and the JavaScript proxy) · plan as stated: secret in the core only, cut recorded
- **Reason:** The pitch protects the new code ("the JavaScript proxy unchanged" at entry, "The JavaScript proxy stays", the rejected shape worries about shipping the known gap "to new code"), and adding the secret to the default proxy later is additive, while adding it now changes behaviour for every consumer who did not opt in.
- **Rejected:** a secret in the JavaScript proxy too — a defensible reading of R0 (D1 calls it "the one gap the Security section names", and that section describes the server shipping today), but it changes the default path, needs a secret source and refusal logic outside the core, and is the larger and harder change to take back after a release.
- **What is cut:** R0 does not hold in this release for the JavaScript proxy. That is the default, and it also serves with `rustPlayback` on when the app has a `urlKeyExtractor`.
- **Conditions:** the requirement keeps the pitch's wording about another app, and the cut stands in Risks naming both situations. The README Security section and the release notes say first that by default there is still no authentication (another app can fetch addresses or read a cached video), and that the secret applies only when the core serves, not with a `urlKeyExtractor`. The census and ship report list R0 for the default proxy as open.
- **Read:** intake.md, breadboard.md; shapeup/rust-release/plan.md; README.md (Security); rust/README.md (head); src/ProxyCacheManager.ts (`enableBridgeServer`, `reverseProxyURL`); shapeup/rust-proxy-foundation/shaping/shaping.md.
- **Rests on:** 2, 6.
- **Assumed:** R0's "the proxy" means the proxy this pitch releases. No file says so, and the maintainer has not confirmed it; if R0 meant the default too, this should be overruled before anything is published. The previous run's Plan Review was answered by the kernel, so nobody had accepted this cut before.
- **Review first:** yes

## 8 · question · Plan (R1 and the consumer app) · wider: apps that install the packed file, JavaScript and native
- **Reason:** R1 says a consumer installs the package, and the breadboard's P4 and V2 say a new React Native CLI app and a new Expo app install the packed file and play. Host apps taking JavaScript from the source tree never exercise the package's file list, entry points or built plugin.
- **Rejected:** plan as stated (host apps pointed at the unpacked output for native code only) — a package missing a JavaScript or plugin file would still pass.
- **Required:** a script makes one CLI app and one Expo app outside the repository workspace and installs the `npm pack` tarball as an ordinary dependency, with cargo off the PATH. No alias, path mapping or `react-native.config.js` entry points back into the repository, and nothing is added for this library beyond what the README tells a consumer to do. Both build on Android and iOS, and each of the four plays once with the core answering. A generated template or a copy of the host app's screens with the repository wiring removed are both acceptable. A cell that cannot be run (a download refused, a launch failure not caused by the package) is reported not accepted with the reason. Device runs go one at a time. The existing host apps keep their source wiring for REQ-5 and REQ-6.
- **Read:** intake.md, breadboard.md; shapeup/rust-release/plan.md; package.json (`files`, entry fields); example/metro.config.js, example-expo/metro.config.js, both react-native.config.js; docs/stacks/library-react-native.md (LIBRARY-06, LIBRARY-08).
- **Rests on:** 2.
- **Assumed:** the package registry can be reached to install the two apps' dependencies; nothing here shows it. This is more work than the previous plan, and the budget was already noted as tight (entry 1).
- **Review first:** yes

## 11 · Cut-List Review · accept-cut-list
- **Baseline:** no baseline.md exists, so the pitch is the baseline. Without the census, I would have shipped what the pitch asks (guarded core, private-origin rule, limits, packaging, pipeline written, security test, comparison) and listed as open whatever it did not close, since this run only prepares a release.
- **Reason:** The census lists nine items and no `ship_blocking`. Each is either a defect of the cut kind recorded in writing (F1 to F5 in the security report, the BOM playlist QA-001, the standalone pack-check red), a cut taken at an earlier gate (R0 for the JavaScript proxy, entry 7; the oldest systems, phones and independent tester, entry 2), or a measured comparison the pitch says to report and fix in a new pitch (the core is a millisecond or so slower on time to first byte and a tenth of a MB on iOS and Android JavaScript heap). None needs a change inside this run, and accepting the list leaves the report stating each as open.
- **Rejected:** `ship-all` — would mean shipping the nine items as met; F1 (Android fetches a revocation-list address from the origin's certificate with no private-address check) and R0 for the default proxy are open security items that the maintainer must see before publishing, so nothing may call them done.
- **Conditions for the ship report and release notes:** list F1 first as open with the maintainer's decision owed before publishing; state R0 open for the JavaScript proxy; state that the comparison does not meet the bar on the figures named; state that the oldest systems, real phones and an independent security person are not accepted; state that the publish pipeline has never run; the BOM playlist case is a new raw idea.
- **Read:** decision-log.md; reports/hammer-census.json; discovery/ledger.md; results/hunt.json; docs/baseline/rust-security-test.md (head); docs/baseline/rust-release-comparison.md (head).
- **Rests on:** 2, 7, 9.
- **Assumed:** (a) The census's description of the REQ-4.2 red (a check core left in rust/dist by the device cells) is right; I did not rerun the pack check, and the ledger says it passes on the tree as left. (b) Figures for time to first byte differ between the ledger (Android 53 against 38 ms) and the comparison file (49 against 48 ms); they come from different runs, both are worse, and I treated the conclusion, not the number, as what matters. The report should quote the file. (c) F1 is Android only, as the report says.
- **Review first:** yes
## 9 · question · Plan (R6 and a pipeline that is never run) · plan as stated: written and checked, cut recorded
- **Reason:** The pitch's "At betting" says R6 and A6 are prepared only, and tagging, releasing and publishing wait for the maintainer.
- **Rejected:** a run in continuous integration — needs the branch pushed and a publish workflow started, which nothing I read authorises.
- **Conditions:** the workflow builds and checks through repository scripts, and those same build and pack-check commands are run on this machine, so only the runner and the publish step are unproven (the breadboard's V3 dry run). Risks and the release notes say it has never run. The plan should not give "not on the default branch" as the whole reason: `publish.yml` already has a manual trigger, so a run from a branch may be possible; it is not done because nobody asked for a push.
- **Read:** intake.md, breadboard.md; shapeup/rust-release/plan.md; .github/workflows/publish.yml.
- **Rests on:** 2.
- **Assumed:** nothing.
- **Review first:** no

## 10 · question · Plan (R9 and the size of the whole cache) · plan as stated: per answer, not a cut
- **Reason:** R9 limits "response size", which a limit per playlist and per file covers. The total size of the cache belongs to `cachePolicy`, and eviction stays in JavaScript (the cache index in Rust is a no-go here).
- **Rejected:** a cache-wide bound in the core — a new feature that crosses into pitch 4.
- **Conditions:** the size limit applies to every kind of answer the core downloads, byte ranges and answers with no declared length included; the limit values are stated in rust/README.md or the release notes, with the cache as a whole left to `cachePolicy`.
- **Read:** intake.md; shapeup/rust-release/plan.md; rust/README.md (head); rust/src/server.rs and origin.rs (limit constants, by search).
- **Rests on:** nothing.
- **Assumed:** nothing.
- **Review first:** no


## Learning

Two rules are on probation (both aimed at second rounds); this run had one round, so neither was tested and neither is promoted, expired or retired: the runs so far give no base rate yet (2 of 10 runs seen). The run loaded one rule set for every build, evaluation and hunt dispatch. No lesson was filed at the close of the earlier, aborted run (entry 5).

## What each step bought

| step | by | changed anything |
|---|---|---|
| Intake gate | gate agent | no (kept defaults) |
| Plan Review | kernel | no |
| Round Close, Verdict, QA gate | kernel | no |
| T0 witness | kernel, 3 attempts, 0 reverted, 28.7 min | no revert needed: all three green first time |
| Round checks | kernel, 0.5 min | one format repair in the security probe test |
| Cut-List Review | gate agent | yes: refused shipping all items as met |

| phase | minutes |
|---|---|
| intake | 0.5 |
| plan | 2.2 |
| build round 1 | 209.4 |
| evaluation round 1 | 33.9 |
| verdict to hunt | 0.1 |
| hunt and census | 4.1 |
| total | 250.2 |

## Outcome

- Verdict: PASS in round 1 of 3 (74 cases graded PASS, none FAIL, none ungraded). Slices green: 3 of 3. QA ran: 6 of 6 charters, 1 finding (QA-001).
- Models: the launch record asked for sonnet for build, evaluation and QA; every dispatch receipt names claude-sonnet-5-5. No difference.
- Evaluation and hunt ran on virtual devices only, one at a time. The hunt did not drive the iOS simulator (time box).

## Verification

| slice | scope | checks passed | trials | last status |
|---|---|---|---|---|
| S1 | core guard, limits, private-origin rule, packaging, host apps, comparison, docs | 23 of 23 | 1 kept (builder ran more without the ratchet) | kept, green |
| S2 | publish workflow | 2 of 2 | 1 | kept, green |
| S3 | security test | 3 of 3 | 1 | kept, green |

No regressions. Round checks (lint, typecheck, 573 JavaScript tests, cargo fmt, cargo test) all exit 0.

## Requirements

| requirement | clause | cases | verdicts |
|---|---|---|---|
| REQ-1 | Another app on the same device cannot use the proxy to fetch an address or read a cached video: a request without this start's secret is refused | 6 | 6 PASS |
| REQ-2 | The core refuses a request for a private or loopback origin | 5 | 5 PASS |
| REQ-3 | The core limits response size, open connections and waiting time | 5 | 5 PASS |
| REQ-4 | A consumer builds with the packed package and no Rust toolchain, CLI and Expo, iOS and Android | 5 | 5 PASS (1 at low confidence) |
| REQ-5 | Release builds of both host apps play from the core on both platforms with Android minification on | 5 | 5 PASS |
| REQ-6 | Playback, seeking and refusal of a bad certificate are observed on an iOS simulator and an Android emulator | 5 | 5 PASS |
| REQ-7 | A security test by an agent that did not write the code is recorded, each finding fixed or accepted in writing | 5 | 5 PASS |
| REQ-8 | A comparison with the JavaScript proxy records five measurements on both virtual devices | 5 | 5 PASS |
| REQ-9 | The publish workflow builds the binaries from the release tag before it publishes | 4 | 4 PASS |
| REQ-10 | The version number, release notes and Security section state what ships | 5 | 5 PASS |
| REQ-11 | The JavaScript proxy never keeps the answer to a range without an end under the whole file's name | 5 | 5 PASS |
| REQ-12 | A Rust method called from JavaScript with a missing argument does not end the iOS app | 4 | 4 PASS |

## The cut list and the known gaps

The gate agent accepted the cut list; nothing is ship-blocking. Each item stays open and is not done:

1. **F1, open, maintainer decides before publishing.** On Android, when the platform trusts a certificate but reports it revoked and the certificate has no OCSP responder, the core fetches the revocation-list address the origin's certificate names, and applies no private-address check to it. A probe made it send a request to a loopback address. Fix: apply the private-origin rule to that address.
2. **R0 is open for the JavaScript proxy.** It has no secret; by default there is still no authentication (another app can fetch addresses or read a cached video). The secret applies only when the core serves, not with a `urlKeyExtractor`. The maintainer confirms before publishing.
3. **The core does not meet the bar on time to first byte or JavaScript heap, on both platforms** (virtual-device figures from the comparison: first byte Android 49 ms against 48, iOS 17 against 16; JavaScript memory Android 2.7 MB against 2.6, iOS 2.4 against 2.3). It is better on peak memory on 1080p HLS and start time on both, and equal on hit rate. Fixing it is a new pitch.
4. **Not accepted:** the oldest supported systems (iOS 15.1, Android API 24; no virtual device here), real phones, and a security test by an independent person.
5. **The publish pipeline has never run.** It is written and checked by file, and its build and pack-check commands run on this Mac; the runner and the publish step are unproven.
6. F2 (64 idle connections hold every slot up to 15 s), F3 (the player's address carries the secret, so logging it logs the secret; the README says not to), F5 (`rncv_core_serve`, which asks for no secret, is an exported symbol, callable only from code in the host app).
7. REQ-4.2: `pack-check.sh contents` run alone is red whenever the device cells ran last, because they leave a check core with the loopback allowance in `rust/dist`; the shipped package passes after the core is rebuilt.
8. **New raw idea:** QA-001, a playlist that starts with a UTF-8 BOM is rewritten wrongly by the core.

## What did not finish

Every slice is green. Nothing unfinished by requirement; the items above are cuts, not unbuilt work.
