# Rust-only proxy, Rust MVC and 3-tier plugin — ship report

Shipped over a PASS: 210 of 210 cases passed in round 3. A ship is not a release: nothing is published, tagged or
merged into `main`, the work goes to a pull request into `release/1.0`, and REQ-14 is only partly met for
byte-range HLS (see the cut list).

## Decision log

Every entry is marked for review, so they stand in order. The lists of files each decision read are left out.

### 1 · Intake & Config · proceed
- **Reason:** The launch record fits the work and the machine: 4 rounds, 5 attempts per slice, `sonnet` for exec, eval and qa (at the floor), and one slice at a time, which suits a machine that cannot run Release builds in parallel. The intake digest matches the receipt and the pitch, the worker skills and agents are on disk, the branch `feat/rust-proxy-mvc-3tier` sits on `release/1.0` with no difference, and the Rust, iOS and Android tools answer.
- **Rejected:** `abort`: no setting contradicts the pitch's appetite or the profile, and no preflight item is missing.
- **Rests on:** nothing.
- **Assumed:** (a) the session's permission mode lets workers edit files and run `yarn` and `cargo`, since `.claude/settings.json` grants only the kernel calls; (b) 4 rounds and 5 attempts are enough for a pitch of this size (R0 to R17, nine breadboard slices) within the ~6 weeks appetite; the budgets are counts and do not measure time.
- **Review first:** yes.
- **For Plan Review to check:**
  - The pitch wins over the detailed plan where they differ: phase P9 and its 12 cells are a no-go, and native methods are removed by "no caller left", not by the count of 18.
  - R16 needs both host apps in Release on iOS and Android, one cell at a time. No entry of the profile's `round_checks` compiles native code, so slices that touch `ios/` or `android/` need their own build check.
  - `docs/planning/rust-proxy-mvc-3tier-plan.md` is untracked and the pitch links to it; it has to be part of what is delivered, or the link breaks in CI.

### 2 · question · S4, round 1 · yes, the slice may edit `rust/tests/prefetch_background.rs`
- **Decision:** Add `rust/tests/prefetch_background.rs` to the S4 row. Add `server.prefetch().set_segment_count(8.0).unwrap();` after two servers only: the first one in `background_off_pauses_at_the_end_of_the_file_and_on_goes_on` and the one in `the_files_of_one_video_download_at_the_same_time_but_not_all_at_once`. No assertion, video size or time limit changes. The second server of the first test uses 2-segment videos and needs no line.
- **Reason:** The pitch (R6) and REQ-14 set the default at 3, and these two tests use 8-segment videos and expect all of them only because every segment used to be the default. Asking for 8 keeps what they check (pause in the background, files at once) with a setup line that is easy to undo.
- **Rejected:** 3 only for C and JNI calls, all segments in the Rust scheduler: two defaults for one scheduler, against "3 when not set", and it changes code already written. Dropping the default of 3: cuts R6. Shrinking the two tests' videos to 3 segments: changes their assertions (REQ-7.1) and they could no longer show the limit of 4 files at once. Leaving both tests red: `test.sh all` (REQ-7.1) fails.
- **Rests on:** nothing.
- **Assumed:** (a) REQ-7.1's "no edit to their assertions" allows an added setup line in an existing test; (b) the worker's report that all six tests of the file pass when every segment is fetched.
- **For the record, the worker's other two deviations (not decided here):**
  - REQ-20.5: only the cross-host half is observed end to end. The https to http half rests on an unchanged flag and the unit test `only_https_to_http_is_a_downgrade`, which the case's `sec_hosts` command does not run.
  - REQ-21.3: an address with no video extension whose file is already on disk is still served, so that older caches keep playing (REQ-22); nothing is fetched for it. This is narrower than "any other address is refused" (REQ-21), so the evaluation and the PO should see it.
- **Review first:** yes.

### 3 · question · S7, round 1 · yes, the slice may edit the five test files
- **Decision:** Add to the S7 row: `src/__tests__/core-only-data-path.test.ts`, `core-only-public-calls.test.ts`, `core-only-use-video.test.tsx`, `one-config.removed.test.tsx`, `one-config.import.test.ts`. Only these edits: (1) in the three `core-only-*` files, drop the `cacheKeyPolicy` import and the `setDefaultCacheKeyPolicy({})` reset; (2) in `one-config.removed`, drop `LFUPolicy` and give `{}` as the `cachePolicy` value; (3) in `one-config.import` case 28.1, replace the `BridgeServer.server` expectation with a spy on `createState` expected not to be called. The spy goes after `freshNativeModules()` (which resets modules; a spy made before it would watch the wrong copy and always pass) and before `importLibrary()`. Because (3) is a new check, the builder shows it fail once with a manager built at import, then restores the source. No case is deleted or skipped.
- **Reason:** S7 removes what these files use (REQ-29), so they cannot stay as they are; S5 and S6 made them and S7 depends on both, so adding them to its row creates no concurrent writer. The edits drop dead setup and keep what each case expects (REQ-23 to REQ-28).
- **Rejected:** keeping `cacheKeyPolicy`, `LFUPolicy` or `BridgeServer` for the tests: cuts REQ-29. Deleting or skipping the failing cases: drops the checks for REQ-26 and REQ-28. A later follow-up slice: leaves 5 suites red at the end of S7 and changes more of the plan. Removing the 28.1 expectation with no replacement: "no manager is built" would be graded by nothing.
- **Rests on:** nothing.
- **Assumed:** the worker's report that with these edits the five suites pass and `tsc` reports nothing for them (run on a scratch copy).
- **For the record, not decided here:**
  - S8 removes native methods that `core-only-data-path.test.ts` and `one-config.no-provider.test.tsx` name. Neither file is in the S8 row today; the loop should add both before S8 opens, or S8 will stop on the same question. Their "never called" expectations must still be able to fail after the methods are gone.
  - `yarn typecheck` stays red on `example/` until the host apps are updated (worker's discovery); S9 owns those files.
  - `plan proofs` lists REQ-29.1, 29.2, 29.3, 29.5, 30.1, 30.2, 30.3, 30.5 as unproven (as the loop reported; not run by me); the loop returns that to the builder once in the same redraft.
- **Review first:** yes.

### 4 · question · S8, round 1 · yes to both edits; S8 also takes the leftover JNI symbol; the native mock stays as it is
- **Decision:** Add to the S8 row: `plugin/src/index.ts`, `docs/baseline/rust-only-1.0-test-mapping.md`, `scripts/rust/build.sh`, `scripts/rust/measure.sh`, `scripts/rust/stop-check.sh` (`rust/src/ffi/android/server.rs` is already there). Nothing is added to S9. Only these edits:
  1. `plugin/src/index.ts`: the header comment only. "a localhost HTTP proxy (NanoHTTPD on Android, an Obj-C++ proxy on iOS)" becomes "a localhost HTTP server (the Rust core, on both platforms)". Then build the plugin again before the package is inspected.
  2. The mapping: one row, as the worker proposed, for `android/src/test/java/com/cachevideo/httpServer/ServerTest.kt`.
  3. `scripts/rust/build.sh`: the Android list of required JNI symbols drops `cancel` and `start`. The iOS list stays, because the C functions stay.
  4. `measure.sh` and `stop-check.sh`: `CORE_JNI` becomes `Java_com_cachevideo_RustCore_serve`. Then remove the `Java_com_cachevideo_RustCore_start` export from `server.rs`, with no new Android warning.
  5. Run `RNCV_LOCAL_ORIGINS=0 bash scripts/rust/build.sh android` to show it passes, and `stop-check.sh`'s self-test.
- **Reason:** (1) REQ-32 says the packed package holds none of the removed server code, and the case names these words; (2) REQ-30 wants every removed test accounted for. The JNI export is a native method with no caller (REQ-31, S8). It also cannot wait for S9: S8 removed the `cancel` export, and `build.sh` still requires it, so by reading the two files the Android core build now fails. The worker's result does not report this.
- **Rejected:** an inspection that ignores comments: weakens the REQ-32.1 check. No mapping row because no check reads `.kt` names: leaves a removed test unrecorded. S9 takes the scripts: leaves the Android build broken at the end of S8 and needs `server.rs` added to S9. Keeping the `start` export: a native method with no caller stays only for two scripts. Restoring the `cancel` export: brings back a method with no caller. Removing the old methods from the native mock, in S8 or S9: the mock is not packed (`!**/__mock__`) and is on neither platform, so no requirement asks for it; it would mean editing many test files, and the "never called" checks that entry 3 said must still be able to fail depend on those mock methods.
- **Rests on:** 3.
- **Assumed:** (a) the Android build failure is read from the script and the sources, not observed; (b) the mock and its test still pass, since S8 did not change them (the full jest run was not made).
- **For the record, not decided here:**
  - The native mock still defines removed methods, and `native-cache-video-http-proxy-mock.test.ts` and one case in `index.test.tsx` test them. This is a cleanup idea for the next cycle.
  - The docs that still name the old servers belong to S9 (REQ-34). `doc-links.mjs` still skips the deleted `ios/GCDWebServer/`.
- **Review first:** yes.

### 5 · Cut-List Review · fix-findings
- **Baseline (version 0.8.1 and the pitch; no `baseline.md` was written):** what ships is R0 to R17 as graded PASS in round 2. A finding goes back only if it makes an app worse off than on 0.8.1, or makes the release say something false about itself, and can be repaired without new design.
- **Decision:** Send back three findings. They are repaired in documents and host apps only. No change to `rust/`, `src/`, `ios/` or `android/`, no change to the event payload or the counting, and no existing assertion is edited. All other items on the census list stay cut.
  1. **QA-001** (REQ-34; also REQ-24, REQ-33). An `RNCV_CACHE_STATUS` key is the bare hash. `explainKey(url).key` carries the prefix and the extension, so both must be removed to match. Expected: the documents say exactly that, and the demo code that compares the two does it. Files: `docs/known-issues.md` (line 21, which names the prefix only), `docs/migration-rust-core.md` (the `keyFor` row offers `explainKey`/`lookup` and says nothing about events), `docs/configuration.md`, `example/src/components/CacheControls.tsx`, `example-expo/src/components/CacheControls.tsx`, `example/src/components/TimingCheck.tsx` (slices off the prefix only). Repro: iOS CLI example, Release, `-RNCV_SOURCE mpegts`; play, switch source and back, the line stays `cache: -`; same with the origin cut.
  2. **QA-007** (REQ-34). `README.md:194` says one HLS video is one entry. A master playlist and each variant played are separate entries under `cache.maxVideos`. Expected: the documents say how entries are counted. Files: `README.md`, `docs/configuration.md` (the `cache.maxVideos` row), `docs/known-issues.md`. Repro: Android CLI example, Release, `maxVideos` 5; play MP4, master, public HTTPS; cut the origin; master shows black video because its variant was evicted.
  3. **QA-005** (REQ-14, documents only, under REQ-34). Prefetch of a byte-range video downloads the whole media file. The code change is cut; the documents must state the limit. Files: `docs/hls-and-ranges.md` (which says prefetch fetches the first `segmentCount` segments), `docs/known-issues.md`. Repro: iOS CLI example, Release, `-RNCV_SCREEN local-list`, no scrolling; the origin logs `GET /byterange/media.ts` with no Range and the file is kept whole.
- **For the loop:** put the new cases under REQ-34 (and REQ-33 for the demo code), so S9, whose files cover all of the above, builds them. A case under REQ-24 would go to S5, which holds no host app or document. `hunt.json` gives QA-007 no `traces_to`, so copy each repro into its case.
- **Reason:** The demo status line stops working on both apps with this branch, and two sentences the release publishes are untrue. All three are cheap to correct before 1.0, 2 rounds are left, and round 2 took about 33 minutes.
- **Rejected:** `accept-cut-list`: ships a false `README.md` sentence new on this branch, a matching instruction that does not work and a dead status line. `ship-all`: the other items are not worth carrying as if done, and several need new design. Sending QA-005 back as code: needs partly cached files, which the core does not have (REQ-12), and 0.8.1 also fetched the whole file. Changing the event to carry the full file name: changes a payload 0.8.1 also sent and two existing test files; easier to decide later than to undo.
- **Cut, and why:** QA-002: names that differ after `%23` share a file; naming unchanged since 0.8.1, no requirement states it. QA-003: cause unknown, not compared with 0.8.1. QA-004: needs a hostile process on the device; no requirement. QA-006: documented, `prefetch.window` raises it. QA-008 to QA-011: demo layout and theme; no requirement states them. Discovery ledger items: documented limits or release leftovers (publishing is a no-go). Twelve-cell gate, publish, tag, merge, Android phone, iOS 15.1, API 24: plan no-gos, not run.
- **Rests on:** 1.
- **Assumed:** (a) on 0.8.1 the demo status line worked, because `keyFor` gave the bare hash (read from the call, not observed); (b) the hunter's device repros are as reported; (c) a correct written instruction is enough for QA-001 in 1.0.
- **Review first:** yes. Before publishing, also look at: QA-003 (first screen blank for 110 s on a slow origin; S3 changed the download path and nobody compared with 0.8.1); QA-002 (wrong bytes served); QA-006 (0.8.1's JavaScript window defaulted to 4 videos, the core keeps 3); whether the event and `explainKey` should spell the key the same way; `package.json` still says 0.8.1, `CHANGELOG.md` has no 1.0 entry and `rust/README.md` still describes `legacyJsProxy`.

### 6 · Cut-List Review · accept-cut-list
- **Baseline (version 0.8.1 and the pitch; no `baseline.md` was written):** what ships is the work as graded in round 3 (210 of 210 PASS, the four Release cells green), with the 15 census items left out. One pitch clause is only partly met: REQ-14 (prefetch warms the first N segments) does not hold for byte-range HLS, which is fetched whole, as on 0.8.1. The documents now say so (REQ-34.8).
- **Decision:** Accept the census list. The three findings entry 5 sent back are repaired: the three demo screens compare the event key without prefix and extension (REQ-33.7), and the documents state how the event key is spelled, how HLS entries count under `cache.maxVideos`, and the byte-range limit (REQ-34.6 to 34.8). What remains is documented limits, unexplained or hostile-process findings for the next cycle, demo cosmetics, release leftovers and plan no-gos.
- **Rejected:** `ship-all`: the listed items are not built or not run, so answering it would record as delivered what is not. `fix-findings`: already used once in this run (entry 5); no remaining item makes it worth reopening in any case, since none is shown to be both worse than 0.8.1 and repairable without new design or investigation.
- **Rests on:** 5 (the baseline and the cuts), 2 (REQ-21.3 keeps serving extensionless files already on disk).
- **Assumed:** (a) the evaluator's grades and device pictures are as reported; (b) a documented byte-range limit is acceptable for 1.0, the code change needing partly cached files that the core does not have; (c) the hunt, run after round 2, still describes `rust/`, `src/`, `ios/` and `android/`, which round 3 did not change.
- **Review first:** yes. To decide before publishing:
  - REQ-14 for byte-range video: accept the limit or reopen it. No Risks row in the plan records this cut; this entry and the census do.
  - QA-002 (names differing only after `%23` share a file, so wrong bytes are served) and QA-003 (first screen blank for 110 s on a slow origin, not compared with 0.8.1) are cut, and a search of `docs/known-issues.md` for them found nothing.
  - Not on the census list: the CI workflow has not been seen to run on GitHub; a player that leaves while the origin is silent seems to be noticed only at the next write (S2 round 2, inferred by the builder, not traced).
  - Round 3 did not drive a source switch or "Run timing" on a device.
  - The round 3 changes were not committed when the evaluation ran.
  - Release leftovers: `package.json` 0.8.1, no 1.0 `CHANGELOG.md` entry, `rust/README.md` still describes `legacyJsProxy`.

## Learning

- Two knowledge-base rules are on probation: `te-70ecafc0` (builder) and `pl-d2995a9c` (plan). Neither is promoted,
  expired or marked `needs-check` by this run. Both apply from the second round on, which says that a round was spent
  and not what went wrong, so no run can show that either worked. Both wait for a person.
- Loaded by this run: `te-70ecafc0` by every build order, `pl-d2995a9c` by the plan order. The evaluation and hunt
  orders loaded no rule; the rule selector did not run for the hunt order.

## What each step bought

| step | by | minutes | tokens | changed anything | answer |
|---|---|---|---|---|---|
| gate L0 | intake (opening the run) | — | — | no |  |
| gate L0 | agent:gate-agent | — | — | no | proceed |
| gate L1 | mechanical | — | — | no | proceed |
| gate L2 r1 | mechanical | — | — | no | proceed |
| gate L3 r1 | mechanical | — | — | no | loop |
| gate L2 r2 | mechanical | — | — | no | proceed |
| gate L3 r2 | mechanical | — | — | no | pass |
| gate QA | mechanical | — | — | no | run |
| gate H | agent:gate-agent | — | — | yes | fix-findings |
| gate L2 r3 | mechanical | — | — | no | proceed |
| gate L3 r3 | mechanical | — | — | no | pass |
| gate H | agent:gate-agent | — | — | no | accept-cut-list |
| slice checks | kernel | 3.9 | 0 | no | 16 attempt(s), 0 reverted |
| dispatch S1-r1-a1 | task-executor | 7.3 | 237219 | yes |  |
| dispatch S1-r1-a1 | task-executor | 4 | 154389 | yes |  |
| dispatch S2-r1-a1 | task-executor | 20.3 | 152958 | yes |  |
| dispatch S3-r1-a1 | task-executor | 16.9 | 334875 | yes |  |
| dispatch S4-r1-a1 | task-executor | 34.8 | 342784 | yes |  |
| dispatch S4-r1-a2 | task-executor | 0.8 | 108402 | yes |  |
| dispatch S5-r1-a1 | task-executor | 14.7 | 158795 | yes |  |
| dispatch S6-r1-a1 | task-executor | 11.3 | 345720 | yes |  |
| dispatch S7-r1-a1 | task-executor | 17.3 | 357268 | yes |  |
| dispatch S7-r1-a2 | task-executor | 2.5 | 149156 | yes |  |
| dispatch S8-r1-a1 | task-executor | 9.7 | 337293 | yes |  |
| dispatch S8-r1-a2 | task-executor | 4.3 | 127799 | yes |  |
| dispatch S9-r1-a1 | task-executor | 21.5 | 213804 | yes |  |
| dispatch evaluate-r1 | spec-evaluator | 22.5 | 175137 | yes |  |
| dispatch S2-r2-a1 | task-executor | 3 | 168681 | yes |  |
| dispatch S4-r2-a1 | task-executor | 2.5 | 103288 | yes |  |
| dispatch S9-r2-a1 | task-executor | 2.3 | 91715 | yes |  |
| dispatch evaluate-r2 | spec-evaluator | 8 | 206351 | yes |  |
| dispatch hunt | qa-edge-hunter | 32.2 | 314731 | yes |  |
| dispatch S9-r3-a1 | task-executor | 3.5 | 179295 | yes |  |
| dispatch evaluate-r3 | spec-evaluator | 11 | 298723 | yes |  |
| round checks r1 | kernel | 15.2 | 0 | no |  |
| round checks r2 | kernel | 13.8 | 0 | no |  |
| round checks r3 | kernel | 10.7 | 0 | no |  |
| gate agent | gate-agent | 0.8 | 59072 | — |  |
| gate agent | gate-agent | 0.7 | 98899 | — |  |
| gate agent | gate-agent | 0.8 | 101924 | — |  |
| gate agent | gate-agent | 1.9 | 109294 | — |  |
| gate agent | gate-agent | 2.7 | 158497 | — |  |
| gate agent | gate-agent | 1 | 95311 | — |  |

| part | minutes |
|---|---|
| intake | 1.1 |
| plan | 2.8 |
| build r1 | 193.5 |
| evaluation r1 | 23.1 |
| build r2 | 24.9 |
| evaluation r2 | 8.2 |
| verdict to hunt | 0.1 |
| hunt and census | 37.3 |
| build r3 | 15.9 |
| evaluation r3 | 11.5 |
| hunt and census | 1.2 |
| total | 319.5 |

## Outcome

- **Verdict:** PASS. Round 1 failed on four criteria, round 2 passed, the Cut-List Review sent three findings back,
  round 3 passed.
- **Rounds:** 3 used of 4, 3 judged.
- **Slices:** 9 of 9 green.
- **QA:** ran after round 2; 14 of 14 charters, 11 findings. Three were repaired in documents and host apps.
- **Models:** the launch record asked for `sonnet` for the builder, the judge and the hunter. The receipts name
  `claude-sonnet-5-6` for all 18 build dispatches, 3 evaluations and 1 hunt.
- **Course:** one row says the loop stepped aside while the hunt order was being opened. The run did not end there
  and nothing was closed.

## Verification

| slice | checks passed | reverted trials | trials | last status |
|---|---|---|---|---|
| S1 | 4 of 4 | 0 | 1 | kept |
| S2 | 9 of 9 | 0 | 2 | kept |
| S3 | 5 of 5 | 0 | 1 | kept |
| S4 | 7 of 7 | 0 | 3 | kept |
| S5 | 3 of 3 | 0 | 1 | kept |
| S6 | 3 of 3 | 0 | 1 | kept |
| S7 | 3 of 3 | 0 | 2 | kept |
| S8 | 3 of 3 | 0 | 2 | kept |
| S9 | 3 of 3 | 0 | 3 | kept |

Round 3 checks, all passing: `yarn lint`, `yarn typecheck`, `yarn test` (690 tests), `cargo fmt --check`,
`cargo test`, the large-MP4 memory test, the build of all host cells, the package inspection, and the four Release
cells (both host apps on an iOS simulator and an Android emulator). `yarn prepare` exits 0. The iOS screenshot of
the React Native CLI app shows `cache: MISS`, the line the hunt saw stay empty.

## Requirements

| requirement | clause | cases | verdicts |
|---|---|---|---|
| REQ-1 | Continuous integration runs on pull requests into `release/1.0` and into `main` | REQ-1.1 to REQ-1.5 | 3 PASS, 2 not applicable |
| REQ-2 | Continuous integration fails when the core formatting or a core test fails | REQ-2.1 to REQ-2.5 | 4 PASS, 1 not applicable |
| REQ-3 | A cache written by version 0.8.1 is kept as a fixture that the core tests read | REQ-3.1 to REQ-3.5 | 5 PASS |
| REQ-4 | The 0.8.1 performance figures the release is compared against are written down | REQ-4.1 to REQ-4.5 | 3 PASS, 2 not applicable |
| REQ-5 | The core sources are separated into model, view, controller and foreign-function folders | REQ-5.1 to REQ-5.5 | 4 PASS, 1 not applicable |
| REQ-6 | Core dependencies point one way: model knows no view, controller or foreign interface; view knows no controller | REQ-6.1 to REQ-6.5 | 4 PASS, 1 not applicable |
| REQ-7 | The restructured core behaves as before: the existing core tests pass unchanged | REQ-7.1 to REQ-7.5 | 5 PASS |
| REQ-8 | Every source file stays within 300 counted lines | REQ-8.1 to REQ-8.5 | 4 PASS, 1 not applicable |
| REQ-9 | Downloading a 600 MiB MP4 raises memory by at most 64 MiB | REQ-9.1 to REQ-9.5 | 5 PASS |
| REQ-10 | One download serves every reader of the same file | REQ-10.1 to REQ-10.5 | 5 PASS |
| REQ-11 | A byte range is answered while the file is still downloading | REQ-11.1 to REQ-11.5 | 5 PASS |
| REQ-12 | A failed or interrupted download leaves no half file that is later served | REQ-12.1 to REQ-12.5 | 5 PASS |
| REQ-13 | Opening and clearing a cache of 10,000 files each take under 5 seconds | REQ-13.1 to REQ-13.5 | 5 PASS |
| REQ-14 | Prefetch warms the first N segments of each video in the window, 3 when not set | REQ-14.1 to REQ-14.5 | 5 PASS |
| REQ-15 | Work for a video that leaves the window is cancelled unless the player is reading it | REQ-15.1 to REQ-15.5 | 5 PASS |
| REQ-16 | Prefetch yields to the player: it starts no new file while the player is downloading | REQ-16.1 to REQ-16.5 | 5 PASS |
| REQ-17 | A developer can ask whether an address is cached and gets the same key that playback uses | REQ-17.1 to REQ-17.5 | 5 PASS |
| REQ-18 | A developer can remove a video by address and the file playback used is deleted | REQ-18.1 to REQ-18.5 | 5 PASS |
| REQ-19 | Configured signing parameters are left out of the cache key everywhere | REQ-19.1 to REQ-19.5 | 5 PASS |
| REQ-20 | Private hosts are refused for every request except exact hosts the developer allows, checked at every redirect | REQ-20.1 to REQ-20.5 | 5 PASS |
| REQ-21 | `.m3u8`, `.mp4`, `.m4v` and `.mov` addresses are cached; any other address is refused with a stated reason | REQ-21.1 to REQ-21.5 | 5 PASS |
| REQ-22 | A cache written by version 0.8.1 is still served after the upgrade | REQ-22.1 to REQ-22.5 | 5 PASS |
| REQ-23 | No video byte and no download passes through JavaScript | REQ-23.1 to REQ-23.5 | 5 PASS |
| REQ-24 | Hooks and public calls keep their names and work through the core | REQ-24.1 to REQ-24.5 | 5 PASS |
| REQ-25 | The video hook waits at most 2 seconds for the server, then plays the origin address | REQ-25.1 to REQ-25.5 | 5 PASS |
| REQ-26 | A removed option or provider property is refused with `OPTION_REMOVED` | REQ-26.1 to REQ-26.5 | 5 PASS |
| REQ-27 | Without a provider, the origin address is used and one warning is raised | REQ-27.1 to REQ-27.5 | 5 PASS |
| REQ-28 | Importing the package calls nothing native | REQ-28.1 to REQ-28.5 | 5 PASS |
| REQ-29 | The JavaScript proxy and its storage, policy and prefetch code are gone | REQ-29.1 to REQ-29.5 | 4 PASS, 1 not applicable |
| REQ-30 | Every removed test names the test that replaces it, or says why none is needed | REQ-30.1 to REQ-30.5 | 4 PASS, 1 not applicable |
| REQ-31 | The old native servers and the native methods with no caller are gone on both platforms | REQ-31.1 to REQ-31.5 | 5 PASS |
| REQ-32 | The packed package holds none of the removed server code | REQ-32.1 to REQ-32.5 | 4 PASS, 1 not applicable |
| REQ-33 | Both host apps play, prefetch and relaunch offline in Release on iOS and on Android | REQ-33.1 to REQ-33.7 | 7 PASS |
| REQ-34 | The README, architecture and migration documents describe what was built, including how to stay on 0.8.1 | REQ-34.1 to REQ-34.8 | 7 PASS, 1 not applicable |

No case names a picture as `n/a`, and the plan lists no `placeholder:` risk.

## The cut list and the known gaps

- QA-005, code half (REQ-14) — evaluation round 3 observations: prefetch still fetches a byte-range HLS video whole; the limit is now in docs/hls-and-ranges.md and docs/known-issues.md (REQ-34.8). The Cut-List Review cut the code change; 0.8.1 fetched the whole file too.
- QA-002 (~, data integrity) — names that differ only after an encoded '#' share one cache file; rust cache_name/address.rs and the decode-then-parse step are unchanged since v0.8.1. Raw idea for the next cycle.
- QA-003 (~) — slow origin leaves the first screen blank for 110 s; cause not established and not compared with 0.8.1. Raw idea for the next cycle.
- QA-004 (~) — 200 idle connections from another process on the device stop new playback requests; needs a hostile local process. Raw idea.
- QA-006 (~) — the core keeps prefetch.window videos (3), fewer than the hook's 4; stated in docs/known-issues.md.
- QA-008, QA-009, QA-010 (~) — demo app cosmetics on Android: clock over the ready line, night mode contrast, Expo status bar icons.
- QA-011 (~) — demo list drifts on iOS; the window-height row is the same in v0.8.1.
- discovery ledger — preCacheFor resolves when the core accepts the address, not when the download ends.
- discovery ledger — REQ-11/12 limits: an origin with no length makes a range wait for the whole download; bytes past Content-Length cannot be detected.
- discovery ledger — removal by address: extensionless files from earlier versions and never-stored variant playlists are left to eviction.
- discovery ledger — the prefetch window is not sent again when configure is applied to a running server.
- discovery ledger — release leftovers: package.json 0.8.1 and no 1.0 CHANGELOG entry, rust/README.md still describes legacyJsProxy, docs/stacks/library-react-native.md names removed paths, rust-compare.sh, rust-index.sh and RNCV_RUN_CORE=0 cannot run, the native mock still defines removed methods.
- plan Risks no-go — release gate with twelve cells, publish, tag, merge to main, Android phone, iOS 15.1, API 24: not run.
- evaluation round 3 — no scroll, source switch or 'Run timing' tap was driven on a device for the repaired demo code (the iOS CLI screenshot of the round checks shows cache: MISS).
- evaluation round 3 — docs/comparison.md:41 (an untracked file outside this work) still says HLS is evicted as one video; some host app screens still listen for the removed httpServerResponseReceived event; cells-check matches its expression inside comments too.

Also to know before publishing:

- `docs/known-issues.md` does not yet mention two of the findings above: names that differ only after `%23` share
  one cache file, so the player gets the wrong bytes (QA-002), and a slow origin left the first screen blank for
  110 seconds (QA-003, not compared with 0.8.1).
- The CI workflow of this branch has not been seen to run on GitHub.
- A player that leaves while the origin is silent seems to be noticed only when the server next writes to it. This
  was inferred by the builder and not traced.
- `preCacheFor` now resolves when the core accepts the address, not when the download ends.

## What did not finish

Every slice is green.
