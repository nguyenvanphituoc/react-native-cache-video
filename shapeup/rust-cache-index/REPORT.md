# Ship report: rust-cache-index (pitch 4)

**BUILT & VERIFIED on virtual devices — deploy pending.** A ship is not a pass: this run passed its evaluation (round 1, then round 2 after a fix for one hunt finding), and ships with the cut list and known gaps below. Nothing was merged, tagged, released or published, and the work is uncommitted in the working tree, on top of the also uncommitted work of `rust-release`.

## Decision log

Entries marked "Review first: yes" come first.

## 1 · Intake & Config · proceed
- **Baseline:** without the launch record I would have kept the settings of the last run (3 rounds, 5 attempts, sonnet), which is what the record carries. The appetite (~4 weeks, proposed) is smaller than pitch 3's in surface (one core feature, six slices V1 to V6) but it touches eviction, migration and the public calls, so 3 rounds may be tight; a spent budget goes to the cut list, so nothing green is lost.
- **Reason:** The launch record and receipt agree (3 rounds, 5 attempts, sonnet for exec, eval and qa; sonnet meets the floor). The intake is the pitch (receipt digest a1a2645c... of shapeup/rust-cache-index/shaping/shaping.md). The project profile fits (library, `yarn prepare`, lint, typecheck, test, cargo fmt and test as round checks, virtual devices only, nothing published). Entry condition met: rust-release closed shipped, its work is in the tree uncommitted on feat/rust-release. cargo is installed, an iOS 27.0 runtime and two Android virtual devices (Pixel_6_Pro, RNCV_Root_API_36) are present.
- **Rejected:** `abort` - nothing in the settings, profile or entry condition stops the run; the open decisions are put to me as questions by the plan step, and the shaping itself says no spike is needed.
- **Open decisions (recorded only, not answered here):**
  - D1 (apps with their own cache policy): open. Intended treatment at the plan question: change the least and take the easiest to undo, so a custom `MemoryCachePolicyInterface` keeps working; no breaking removal in this run, the built-in policies run in the core.
  - D2 (text of REQ-021, REQ-043, REQ-050 unknown, outside the repo): open. Intended treatment: R0 to R6 of the pitch are the requirement set; the plan and ship report state that the three clauses were never compared, which the maintainer owes before publishing.
  - D3 (is the JavaScript proxy removed): open; pitch 3 kept it as the default. Intended treatment: the pitch's own fallback, that the core's index and limit apply with Rust playback on, the JavaScript registry stays for the default proxy and for a `urlKeyExtractor` (A5 retires only what nothing uses), and R0 and R1 are reported as not holding for the default proxy, as R0 of pitch 3 was.
- **For later gates:** the rust-release work is uncommitted in the tree and is not evidence here; this run needs its own orders and T0 results. Oldest supported systems (iOS 15.1, Android API 24) are not installed: R2's upgrade and the matrix are reported not accepted on them; nothing is downloaded. Device runs go one at a time. Real phones are out. Nothing is merged, tagged, released or published. Open items from the rust-release report (F1 Android revocation-list address, R0 for the JavaScript proxy, BOM playlist, publish pipeline never run) are not this pitch's to close and must stay listed as open.
- **Read:** run-args.json, receipt.json, intake.md; shapeup/rust-cache-index/project-profile.md, shaping/shaping.md, shaping/breadboard.md; run records shapeup/rust-release/REPORT.md (open items, by search); cargo, simulator runtimes and Android virtual devices on this machine.
- **Rests on:** nothing in this log; entries 2, 6 and 11 of the rust-release log.
- **Assumed:** (a) the virtual-devices-only and nothing-published instruction relayed by the loop is still in force; I did not see it. (b) The intended treatments of D1 to D3 are mine, not the maintainer's, and may be overruled. (c) The pitch is a bet: its status is `draft` and its appetite "proposed", and no file records the maintainer's bet beyond the loop's word.
- **Review first:** yes

## 2 · question · Plan, scope of R0/R1 and fate of the old registry file · yes, narrow with conditions; old file left untouched
- **Reason:** The pitch's own fallback for D3 (shaping D3, RH7) already allows R0 and R1 to apply only with Rust playback on, and README says the secret and the core's behaviour already apply only for "option on and no `urlKeyExtractor`", so the same line for the index changes the least. Custom policies and delegates are public (RH1), so leaving them on the JS registry is the easiest to undo and breaks no one. The old file is left untouched because deleting it is irreversible and switching `rustPlayback` off must still find the cache; staleness is harmless if the index is the only reader once it exists.
- **Decision (conditions I require in the plan):**
  1. Narrowing to the scope "rustPlayback on, no `urlKeyExtractor`, built-in policy" is accepted. The cut is recorded under Risks naming (a) default JS proxy, (b) custom `MemoryCachePolicyInterface` or `MemoryCacheDelegate`, (c) `rustPlayback` with a `urlKeyExtractor`; for these R0 and R1 are reported "not held", with the same failure modes as today. README (Known limitations and the Rust core section) and the changelog say so first, before the feature.
  2. One owner per start. The core index exists and evicts only in the in-scope mode. In (a), (b), (c) the core must not create an index or evict in that folder, and in the in-scope mode the JS registry must not load, evict or write. Two evictors on one folder is the failure R0 forbids; a case must prove it for each of the four modes.
  3. Migration is read once and recorded in the index (a marker). After that the index never re-reads the old file, so a stale file cannot bring back a removed video (R5). Cases: migrate, remove, restart with the old file still present, video stays gone; and carry-over of range totals (RH5).
  4. Old file untouched. When `rustPlayback` goes off (or an extractor or custom policy is added), JS loads the old file and reconciles with the disk as it does today; a case must show missing files (evicted by the core meanwhile) do not crash or delete anything extra. Going back on, the core's own index (reconciled with the disk) wins, not the old file.
  5. A custom policy or delegate with `rustPlayback` on and no extractor must be a stated, tested mode (JS registry owns, core does not evict), not an accident.
  6. The existing release-report items about the JS proxy stay listed as open; a removal of the JS registry (A5/V6) is limited to code nothing uses, which after this narrowing is nothing, so V6 shrinks to checks and docs.
- **Rejected:** (i) Making the core index serve all four modes: needs a JS callback per access for custom policies (undoes R1) or a breaking removal, outside the pitch and harder to undo. (ii) Removing the old file after migration: irreversible, breaks switching the option off, and no requirement needs it. (iii) Narrowing without a recorded cut: the pitch's R0/R1 would be claimed silently over modes that fail it.
- **Read:** decision-log.md; shapeup/rust-cache-index/shaping/shaping.md and breadboard.md; README.md (Security, Rust core, Known limitations); src/ProxyCacheManager.ts (enableMemoryCache, clearCache, applyRustReport, by search); src/Provider/MemoryCacheProvider.ts (by search only); the loop's survey facts.
- **Rests on:** entry 1 (open decisions D1 and D3, intended treatments).
- **Assumed:** the survey facts relayed by the loop are accurate (JS registry only exists with a valid cachePolicy; core serves HLS only without an extractor); that today's JS reconcile tolerates files deleted behind its back (I did not read it fully, so condition 4 needs a case); the maintainer has not bet otherwise.
- **Review first:** yes

## 3 · Cut-List Review · sent back (QA-003 must be fixed; no answer recorded)
- **Baseline:** with no baseline.md the pitch is the baseline (records fall behind the disk; a crash leaves files nothing counts; R2 an upgrade keeps the cache). Without the census I would have accepted the cut list and carried every QA finding.
- **Reason:** QA-003 is the one item that undoes the pitch's own claim. Today's JavaScript registry, once lost, leaves orphan files that nothing evicts: the cache stays playable and only leaks disk. The new index, once lost, empty, truncated, with a BOM, or after rustPlayback goes off and on, adopts an HLS cache one file per video and an LFU count limit then deletes about 30 of 33 files, playlists included (the iOS Release app was left with 3 loose .ts files). That is worse in kind than the baseline, on exactly the damage path the pitch exists for (R0 crash, R2 upgrade keeps the cache), and the switch off/on path is ordinary use. It is a cache, so no user data is lost, but the cached videos are gone and must be downloaded again. The fix is small and local (the core's adoption, S1's `index.rs`): group adopted files by owner, or never evict adopted loose files by count. It fits one focused round of 2 left.
- **Required fix (one focused round, only this):** adoption must not turn a playlist's segments into separate counted videos. Either adopt by owner (read the cached playlist to group its files) or mark adopted loose files so a count limit never evicts them singly (a size limit may). Needs a case and a check: 3 HLS videos / 33 files, index missing, empty, truncated and BOM, LFU 3, then no playlist or segment deleted; plus the off-and-on path.
- **Carried, with conditions (accept-cut-list at the next visit):** QA-004 (quadratic index work, 26 s at 10000 files; state the file-count range that is fine in README and rust/README), QA-002, QA-001, QA-005 (cosmetic, listed as known gaps), count limit proven in the core's tests only, MP4 local play not an access and no HIT, R0 and R1 not held for the default proxy, custom policy and extractor (entry 2), REQ-021, REQ-043 and REQ-050 never compared, oldest systems, real phones, Android hunt, and the pitch 3 open items stay listed as open in the report.
- **Hunt breach, recorded:** the hunter launched the iOS example app with no arguments and about 60 MB (12 files) streamed from the public test stream into the simulator sandbox, against the do-not-download rule. It was stopped at once, nothing else touched the network, the files are only in the simulator sandbox, and the evaluator's artifacts were not touched. Not a ship blocker; it goes in the ship report, and the Android hunt is not run.
- **Rejected:** `accept-cut-list` or `ship-all` now: either would carry QA-003 unfixed over a path the pitch is about. I am not choosing between them until the fix is in. This return is the first at this gate; a second ends the run.
- **Read:** decision-log.md; reports/hammer-census.json; discovery/ledger.md; qa/hunt-report.md. docs/baseline/rust-index-matrix.md not opened (the cells are not the issue; the count limit is already noted as core-test only).
- **Rests on:** entries 1 and 2 (scope: index owns only rustPlayback on, no extractor, built-in policy).
- **Assumed:** the ledger's figures for QA-003 are accurate (I did not rerun them); the fix is small as S1's ledger note ("adoption by playlist grouping would need the core to parse cached playlists") suggests, though that note says parsing was left out, so it may cost more than I think; if it does, the cheaper fallback (never evict adopted loose files by count) is acceptable.
- **Review first:** yes

## 4 · Cut-List Review · accept-cut-list
- **Baseline:** the pitch is the baseline (no baseline.md): records fall behind the disk, a crash leaves files nothing counts, an upgrade keeps the cache. Against it, the cache after a lost index is now no worse than today's JavaScript registry: it may keep files, it no longer deletes whole videos by count.
- **Reason:** QA-003, the one item I sent back, is fixed. Adopted files are marked loose and a count limit neither counts nor evicts them (a size limit may). The evaluator graded round 2 PASS, reran every suite itself, passed REQ-9.6 and REQ-9.7 with no regression, and re-ran the device cells (self-test, cli-android, ios on both apps). The census has no ship-blocking item and its remaining list matches what entry 3 said I would carry.
- **Builder's order of work:** the fix was written before its tests, and the red run was shown after, by switching the mark off. It matters little: the check was seen to fail without the fix, and the evaluator re-derived the result on its own. It is a process deviation, to be listed in the ship report. The one edited test encoded the old behaviour (an adopted file counted toward a count limit), which was the bug; the edit registers a listed video instead and leaves the other assertions as they were. That is correcting a wrong expectation, not weakening a check, but the report must name it so the maintainer can look.
- **Carried (conditions for the ship report, all still apply):** the new consequence (a cache grown by the default proxy while the option was off is trimmed only by a size limit, remove or clear; a size limit may still delete a loose playlist or segment singly); QA-004 with the file-count range stated in README and rust/README; QA-001, QA-002, QA-005; count limit proven in the core's tests only; MP4 local play not an access, no HIT; R0 and R1 not held for the default proxy, a custom policy or delegate, and an extractor (entry 2); REQ-021, REQ-043, REQ-050 never compared; oldest systems, real phones, Android hunt not run; the expo-android cell not rerun in round 2 (earlier result stands, not re-proved after the fix); the plan defect (swapped check file names, fixed); the hunt's download breach from entry 3; the pitch 3 open items listed as open.
- **Rejected:** `ship-all` - there is no ship-blocking item to override, and the carried list is real and must be named, not folded away.
- **Read:** decision-log.md; reports/hammer-census.json; discovery/ledger.md (S1 r2 and Round 2); results/evaluate-r2.json and S1-r2-a1.json; evaluation/EVAL-FEATURE-rust-cache-index.md; rust/src/index.rs (loose flag, count eviction, adoption, by search).
- **Rests on:** entries 2 and 3.
- **Assumed:** the evaluator's reruns are accurate (I did not rerun them); I read the fix only by search, not in full; expo-android after the fix is unchanged because the fix is in the core's index and size-android was checked (+2.6 MB, under the limit).
- **Review first:** yes

## Learning

No rule is on probation and no lesson was filed; nothing in this run recurred or cost an attempt that a later worker could be held to. The run loaded the same single rule set for every dispatch.

## What each step bought

| step | by | changed anything |
|---|---|---|
| Intake gate | gate agent | no |
| Plan Review | kernel | no |
| Round Close (rounds 1 and 2), Verdict (rounds 1 and 2), QA gate | kernel | no |
| Plan question (scope of the index) | gate agent | yes: allowed the narrowing, with six conditions the plan carries |
| QA hunt | hunter | yes: found QA-003, which the evaluator had not |
| Cut-List Review, first time | gate agent | yes: sent QA-003 back to be fixed; a second round followed |
| Cut-List Review, second time | gate agent | no: accepted the cut list |
| T0 witness | kernel, 4 attempts, 0 reverted, 11.1 min | no revert needed |

| phase | minutes |
|---|---|
| intake | 0.7 |
| plan | 4.3 |
| build round 1 | 110.8 |
| evaluation round 1 | 17 |
| build round 2 | 14.8 |
| evaluation round 2 | 11.2 |
| hunt and census | 0.4 |
| total | 159.3 |

## Outcome

- Verdict: PASS in round 1 of 3 and again in round 2 (a focused round for one finding). Slices green: 3 of 3. QA ran: 10 of 10 charters, 5 findings, one fixed (QA-003).
- Models: the launch record asked for sonnet for build, evaluation and QA; every dispatch receipt names claude-sonnet-5-5. No difference.
- Evaluation and cells ran on virtual devices only, one at a time. In round 2 the evaluator reran the self-test, one Android cell and the iOS cell for both apps; `expo-android` was not rerun after the fix.

## Verification

| slice | scope | checks passed | trials | last status |
|---|---|---|---|---|
| S1 | the core's index and its C API | 4 of 4 (round 1), 4 of 4 (round 2 fix) | 2 | kept, green |
| S2 | bridges (iOS, Android) and JavaScript | 6 of 6 | 1 | kept, green |
| S3 | device cells, host apps, report checks, documents | 7 of 7 | 1 (re-run once after the first run was stopped) | kept, green |

No regressions. Round checks (lint, typecheck, 606 JavaScript tests, cargo fmt, cargo test) exit 0 in both rounds. The core adds at most 2607008 bytes on Android (x86_64) against a limit of 3145728.

## Requirements

| requirement | clause | cases | verdicts |
|---|---|---|---|
| REQ-1 | With `rustPlayback` on, no `urlKeyExtractor` and a built-in policy, one index written atomically by the core decides what is cached, and after a forced kill the next start matches the files on disk | 5 | 5 PASS |
| REQ-2 | In that mode the count limit of `LFUPolicy` and the size limit of `LFUSizePolicy` hold while JavaScript is busy or paused | 5 | 5 PASS |
| REQ-3 | The first start in that mode carries the old JavaScript registry over once, byte-range totals included, so no cached video downloads again | 5 | 5 PASS |
| REQ-4 | `FreePolicy`, `LFUPolicy` and `LFUSizePolicy` pick the same victims in the core as they do in JavaScript today | 5 | 5 PASS |
| REQ-5 | A video being played or downloaded is never evicted | 5 | 5 PASS |
| REQ-6 | `clearCache`, `removeCachedVideo`, `preCacheFor`, `preCacheForList` and `usePrefetch` behave as before, and a removed video does not come back, even with the old registry file still present | 6 | 6 PASS |
| REQ-7 | The cache status events (`HIT`, `MISS`, `STALE-FALLBACK`) are still emitted | 5 | 4 PASS (1 not applicable, reason stated) |
| REQ-8 | MP4 and prefetch files that JavaScript downloads register through the index and are evicted with it | 5 | 5 PASS |
| REQ-9 | A damaged index, or one of an unknown version, never deletes the cache without notice | 7 | 7 PASS |
| REQ-10 | Exactly one owner decides eviction for a cache folder in each start: the core in the in-scope mode, the JavaScript registry in the default proxy, with a custom policy or delegate, and with a `urlKeyExtractor`; the old registry file is never changed by the core | 5 | 5 PASS |
| REQ-11 | The in-scope mode is observed on an iOS simulator and an Android emulator in both host apps: a forced kill, an upgrade and the limit while JavaScript is paused | 5 | 5 PASS |
| REQ-12 | The README, the release notes and the Rust README say first which modes the index covers and which keep the JavaScript registry | 5 | 3 PASS (2 not applicable, reason stated) |

REQ-7 says the three statuses are still emitted: `MISS` and `STALE-FALLBACK` are; no proxy emits `HIT` today (the type names it), so no case expects one.

## The cut list and the known gaps

The gate agent accepted the cut list; nothing is ship-blocking. Each item stays open and is not done:

1. **The index covers one mode of four.** R0 and R1 are **not held** for the default proxy, for a custom `MemoryCachePolicyInterface` or `MemoryCacheDelegate`, and for `rustPlayback` with a `urlKeyExtractor`: in those the JavaScript registry is unchanged, with today's failure modes (it is written only at disable, a crash loses it, eviction pauses while JavaScript is busy). The core creates no index and evicts nothing there. The old registry file is never changed, so switching the option off and on works.
2. **REQ-021, REQ-043 and REQ-050 were never compared** with what was built: their text is outside the repository. R0 to R6 of the pitch were the requirement set. The maintainer owes the comparison before publishing.
3. **Loose files.** After the fix for QA-003, files adopted at start (a lost or damaged index, files the default proxy wrote while the option was off) are never counted or evicted by a count limit. Only a size limit, `removeCachedVideo` or `clearCache` removes them, and a size limit can delete a loose playlist or segment on its own. The fix was written before its tests (the failing run was shown afterwards by switching the mark off), and it changed one existing test that had encoded the old behaviour: look at both.
4. **QA-004:** index work grows with the square of the number of files (1000 files 0.4 s, 4000 files 4.6 s, 10000 files 26 s; lowering the limit from 4000 entries to 100 took 14.8 s). The README says to keep a cache to a few thousand files.
5. **QA-002, QA-001, QA-005:** `clearCache` leaves unlisted files (one is adopted at the next start); a URL ending in `.part` gives a name the index refuses; `register` refuses an absolute path spelled differently from the start call.
6. The count limit is proven by the core's tests only, not on a device (the core registers a new video before JavaScript can be blocked); the device cells use a size limit.
7. An MP4 played from its local path is not counted as an access; `getCachedFile()` returns `undefined` in the index mode; no `HIT` is emitted.
8. **Not accepted or not run:** the oldest supported systems (iOS 15.1, Android API 24), real phones, an Android hunt, and `expo-android` after the round 2 fix.
9. **Process breaches to know:** the hunt launched the iOS example app with no arguments and its default screen streamed the public test stream (about 60 MB, 12 files, in the simulator's sandbox only) against the do-not-download rule; it was stopped at once. Builders edited files with shell scripts instead of the edit tool in several places, inside their allowed files. One plan defect (the check files of REQ-9.6 and REQ-9.7 were swapped) and one plan correction (REQ-7.1 expected a `HIT` no proxy emits) were fixed during the run.
10. **Open items of `rust-release` stay open:** the revocation-list address on Android is fetched with no private-address check (maintainer decides before publishing), the JavaScript proxy has no secret, a playlist with a byte-order mark is served wrongly, the core is slower than the JavaScript proxy on first byte and on JavaScript heap, and the publish pipeline has never run.

## What did not finish

Every slice is green. Nothing unfinished by requirement; the items above are cuts, not unbuilt work.
