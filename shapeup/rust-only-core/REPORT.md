# Ship report: rust-only-core (pitch 6)

**BUILT & VERIFIED on virtual devices, deploy pending.** A ship is not a pass: this run failed the evaluation in rounds 1 and 2, passed it in round 3 (137 of 137 criteria), and ships with the cut list and known gaps below. One fix made after the round 3 verdict (QA-001) was not graded again.

## Decision log

Entries marked "Review first: yes" come first. Run-record paths are removed from the entries.

## 2 · question · round 2 verdict, three cases that may be plan defects · 26.3 (b), 26.4 (b), 28.1 (b)
- **Reason:** REQ-26.3 and REQ-26.4 describe behaviour the public `reverseProxyURL` contract has long had (INVALID_URL guard; never throws, returns the origin address with one named warning), so the plan is amended and the tests assert the real codes; changing them would break existing public behaviour for no pitch clause. REQ-28.1 needs the provider to keep the core running in the background, which changes battery and OS-limit behaviour that cannot be measured on virtual devices, so it is cut on the record rather than built blind.
- **Decisions:**
  1. REQ-26.3 (b): amend the case to `https://h/v.ts` gives UNSUPPORTED_URL, and `ftp://h/v.mp4` and an empty string give INVALID_URL (address returned unchanged, one warning); the test asserts those codes. No migration-guide entry.
  2. REQ-26.4 (b): amend the case to the existing behaviour: before the core starts, the origin address comes back with one SERVER_NOT_STARTED warning (APP_BACKGROUNDED if stopped by the background); the test asserts it.
  3. REQ-28.1 (b): cut. Document in the README, the migration guide and the config comments that `prefetch.runInBackground` has no effect while the provider stops the server in the background. Amend the case to say so (REQ-28.2, .4, .5 stay as built). Report it at the census as a cut and not as met. The plan's name `prefetch.background` should read `runInBackground`, the name in the code. Carry it as a new raw idea: keep the core running in the background, to be decided with real-device evidence.
- **Rejected:** 1(a) and 2(a): change existing public behaviour, break callers that rely on the never-throws, always-playable contract, and break the "change the least" test. 3(a): changes the provider's lifecycle with consequences that cannot be measured here, hard to undo, and would risk REQ-24 and REQ-6.4 background cells.
- **Read:** decision-log.md (entry 1), plan.md (REQ-26, REQ-28, REQ-6.4, Risks), shaping.md (R3), discovery/ledger.md, src/ProxyCacheManager.ts (reverseProxyURL), src/Hooks/useProxyCacheProvider.tsx (background branch). Not opened in full: evaluate-r2.json, the evaluation file, core-mp4-route.test.ts; the ledger lines cite the same findings.
- **Rests on:** 1.
- **Assumed:** that the evaluator's failures on these three cases are only the plan-wording mismatches the ledger describes. R3 in the pitch says prefetch is "set by configuration" and does not require background keep-alive, so the cut weakens the plan's REQ-28, not a pitch requirement. Amending the case wording is the loop's, not mine, to do.
- **Review first:** yes (3 cuts a plan requirement and changes what ships)

## 3 · Cut-List Review · accept-cut-list
- **Reason:** The census says `ship-now` with no ship-blocking item, and checked against the pitch's problem statement that holds. The one hunt finding that failed the comparison, QA-001 (a silent loss of the cache bound), was fixed in round 3 attempt 2. It is proved by T0 and jest (REQ-16.7 to 16.9) but the evaluator did not re-grade it. That is a recorded gap in the evidence and not a reason to block, and Ship Sign-off should read it as such. QA-002 (a ranged read of an uncached MP4 holds about twice the file, 1.28 GB resident for a 600 MiB file) is the most serious carried item. It is measured on a Mac process only, and the core's memory was not measured on a phone. It only bites a very large MP4, since the file limit is 2 GiB and typical MP4s are far smaller. The README, the migration guide and rust/README already say that a large uncached MP4 is buffered whole and that the first seek waits for the full download, but none of them states the 2x memory figure. I judge that a known limit to carry as the first item of the next cycle, not a blocker. REQ-28.1 is a cut taken at entry 2, documented in four places, and R3 of the pitch does not require background keep-alive. The iOS busy prefetch figure (core 125 against JS 187.5) means the pitch's "works better while JS is busy" is supported on Android only. The documents claim no gain and report-check only-perf passes, so this is an honest limit and not a false claim. The oldest-system cells and the device-level hunt charters were not run. They are stated as not accepted, and the pitch lists real phones as a no-go. The cut list stands.
- **Rejected:** `ship-all`: it would ship the cut items as if met. `hold` or findings over QA-002: nothing is measured on a device, the failure needs a file of hundreds of MiB, and a memory cap or streaming read is new work outside this run. This is a judgment call for the PO.
- **Read:** decision-log.md (entries 1, 2), reports/hammer-census.json, discovery/ledger.md, qa/hunt-report.md, the head of evaluation/EVAL-FEATURE-rust-only-core.md, the problem frame and requirements of shaping/shaping.md, and a grep of README, CHANGELOG, migration guide and rust/README for MP4 memory wording. I did not open plan.md in full or results/hunt.json beyond a grep.
- **Rests on:** 1, 2.
- **Assumed:** that typical MP4s in this library's use are well below hundreds of MiB, so QA-002 is a tail case. The memory cost on a phone is unknown. I also assumed the census's comparison with the pitch statement is complete, since no baseline.md exists.
- **Review first:** yes (QA-002 may be a real out-of-memory risk for large MP4s on phones, and the default engine now routes MP4 through the core; also the answer changes what ships).
## 1 · Intake & Config · proceed
- **Reason:** The launch record (sonnet for exec, eval and qa; 4 rounds; attempt budget 5; 2 parallel scopes) is at or above the model floor. The profile has a real build probe (`yarn prepare`) and setup probe (`cargo --version`, passed), and round checks that fit a library with a Rust core. The pitch's ~8.5 week appetite supports 4 rounds. The pitch itself says its parts add up to 8.75 weeks, so cuts will come at the census. The standing constraints (virtual devices only, one device run at a time, no downloads, no commit/push/tag/publish) are recorded in the profile.
- **Rejected:** `abort` - nothing in the settings is unsafe or inconsistent with the pitch.
- **Read:** (no earlier decision log; this is the first gate), (run record), (run record), shapeup/rust-only-core/project-profile.md, shapeup/rust-only-core/shaping/shaping.md (appetite and requirements R1-R16).
- **Rests on:** nothing.
- **Assumed:** That the loop's L0 block (fence canary refused, knowledge base files present under shapeup/knowledge-base) is accurate; I did not re-run the canary. I did not read breadboard.md or spike-A4.md in full; they belong to Plan Review.
- **Review first:** no


## Learning

`kb review` named two rules on probation, loaded by orders of this run: the planning rule about calling the real native method with bad values (`pl-37597bcf`) and a builder rule (`te-e4c165ef`). The failure class `round.ge2` (a second or later round) happened again in two runs that loaded each rule, so the review retired both and filed them as harness defects (HD-003 and HD-004). In words: the runs so far do not show these rules keeping a second round away.

Retro Ownership answered `file` for two lessons the run's own gate rows support, both on probation from now on: `pl-d2995a9c` (a requirement that names a default needs a case that starts from the bare entry point with nothing set; the provider with no props still used the old engine after round 1) and `te-70ecafc0` (read what the native code really returns before writing a native mock or a type guard; the mock gave the index policy as a number while the core sends a name). Rules loaded by this run's orders: the planning rule set and the builder rule set, recorded in each dispatch.

## What each step bought

| step | by | minutes | tokens | changed anything | evidence |
|---|---|---|---|---|---|
| gate L0 | intake (opening the run) | — | — | no | (ledger): null |
| gate L0 | agent:gate-agent | — | — | no | (ledger): proceed |
| gate L1 | mechanical | — | — | no | (ledger): proceed |
| gate L2 r1 | mechanical | — | — | no | (ledger): proceed |
| gate L3 r1 | mechanical | — | — | no | (ledger): loop |
| gate L2 r2 | mechanical | — | — | no | (ledger): proceed |
| gate L3 r2 | mechanical | — | — | no | (ledger): loop |
| gate L2 r3 | mechanical | — | — | no | (ledger): proceed |
| gate L3 r3 | mechanical | — | — | no | (ledger): pass |
| gate QA | mechanical | — | — | no | (ledger): run |
| gate H | agent:gate-agent | — | — | no | (ledger): accept-cut-list |
| T0 witness | kernel | 9.1 | 0 | no | (ledger): 11 attempt(s), 0 reverted |
| round checks r1 | kernel | 1.1 | 0 | no | (ledger) |
| round checks r2 | kernel | 0.8 | 0 | no | (ledger) |
| round checks r3 | kernel | 0.8 | 0 | no | (ledger) |

| phase | minutes |
|---|---|
| intake | 0.7 |
| plan | 3.3 |
| build r1 | 96.4 |
| evaluation r1 | 2.6 |
| build r2 | 54.4 |
| evaluation r2 | 2.3 |
| build r3 | 3.4 |
| evaluation r3 | 2.2 |
| verdict to hunt | 0 |
| hunt and census | 14 |
| total | 179.3 |

The minutes of the second table cover the whole run (about 3 hours): building took 96 minutes in round 1, 54 in round 2 and 3 in round 3; evaluation took about 2 minutes a round. Round 1 changed the plan and the code (four failed cases), round 2 changed the code and the plan again (three failed cases, two of them plan defects), round 3 changed tests, comments and documents only.

## Outcome

- Verdict: round 1 FAIL (4 cases and 2 slice rows), round 2 FAIL (3 cases), round 3 PASS (137 criteria). Rounds used: 3 of 4, all judged. Slices green: 5 of 5 planned.
- QA: ran, 12 of 12 charters, 7 findings, no device cell run in the hunt (drove the core through its C entry points and the JS layer under Jest). One finding (QA-001) was ship-blocking by the baseline test and was fixed in round 3 attempt 2; the evaluation is once per round, so that fix was not graded again.
- Models: the launch record asked for sonnet for exec, eval and qa; the dispatch receipts name claude-sonnet-5-5 for 12 builder dispatches, 3 evaluator dispatches and 1 hunter dispatch. No difference from the record.
- Not run: the oldest supported systems (no virtual device installed) and real phones (a no-go of the pitch).
- Baseline: approximate. No baseline file exists; the pitch's problem statement was the baseline.

## Verification

| slice | checks passed of total | trials | last status | in |
|---|---|---|---|---|
| S1 | 4 of 4 | 1 | kept | round 1 attempt 1 |
| S2 | 6 of 6 | 1 | kept | round 1 attempt 1 |
| S3 | 2 of 2 | 1 | kept | round 1 attempt 1 |
| S4 | 6 of 6 | 6 | kept | round 3 attempt 2 |
| S5 | 6 of 6 | 2 | kept | round 2 attempt 2 |

No trial was reverted. The round checks (lint, typecheck, the whole jest suite of 784 tests, the format check and the whole cargo suite) passed in round 3 after the last change.

## Requirements

A projection of the round 3 evaluation, never a verdict. REQ-26 to REQ-28 were added after round 1.

| req | clause | graded cases | result |
|---|---|---|---|
| REQ-1 | The core serves an MP4 request through the local server, with the same key and file rules as HLS files | 5 | 5 PASS, 0 other |
| REQ-2 | An MP4 is downloaded once, a range request (seek) is answered from the file, and it plays again offline | 5 | 5 PASS, 0 other |
| REQ-3 | Every request to the core server must carry the per-start secret, in every configuration | 5 | 5 PASS, 0 other |
| REQ-4 | The core refuses to fetch a revocation-list address that is private, local or a name that resolves to one | 5 | 5 PASS, 0 other |
| REQ-5 | A playlist that starts with a byte order mark is parsed and plays | 3 | 3 PASS, 0 other |
| REQ-6 | Prefetch runs inside the core, within the window and concurrency set by configuration, and keeps going while JS does not poll | 5 | 5 PASS, 0 other |
| REQ-7 | The core applies key rules given as JSON, and `explainKey(url)` returns the key and the rule that produced it | 5 | 5 PASS, 0 other |
| REQ-8 | With no key rules, a URL gets the same cache key the previous version gave it | 2 | 2 PASS, 0 other |
| REQ-9 | When the cache is over its limit the core sends a request with an id and the candidates, applies the victims the developer returns, never evicts a protected or in-use video, and drops a late or unknown reply | 5 | 5 PASS, 0 other |
| REQ-10 | When no valid reply arrives within the timeout, the core applies its built-in policy so the limit holds, and emits a fallback event naming the request | 5 | 5 PASS, 0 other |
| REQ-11 | The core counts accesses per key and hands them out in batches; when not polled the batches coalesce into counts, and no count is lost | 5 | 5 PASS, 0 other |
| REQ-12 | The core records structured events (request, hit or miss, bytes, eviction, prefetch, clear, error) in a ring buffer, hides signed query strings, and counts the events lost to overflow | 5 | 5 PASS, 0 other |
| REQ-13 | `dump` lists every cached entry with key, size, count and last access, and `status` reports the totals | 4 | 4 PASS, 0 other |
| REQ-14 | A cache of 10,000 files starts, and clears, in under 5 seconds each, and `clear` leaves no cache file behind | 4 | 4 PASS, 0 other |
| REQ-15 | A cache folder the previous version wrote, including files its index does not list, is read at the first start without downloading a cached video again | 5 | 5 PASS, 0 other |
| REQ-16 | The core is the default engine; the JS proxy runs only with `legacyJsProxy` set, with a deprecation warning in the log | 6 | 6 PASS, 0 other |
| REQ-17 | When the core is missing the library fails with the stable code `CORE_MISSING` and the host app shows it, and does not fall back silently | 4 | 4 PASS, 0 other |
| REQ-18 | A removed option (request delegate, key function, `onAccess` or `onEvict` that change a Map) is refused at `configure` with the stable code `OPTION_REMOVED` | 4 | 4 PASS, 0 other |
| REQ-19 | One config object (cache, prefetch, keyRules, logging, clear) is checked at `configure`, and a wrong value is refused with a config error that names the field | 5 | 5 PASS, 0 other |
| REQ-20 | The JS layer hands each eviction request to the developer's policy and sends its answer back, and hands access batches and log events to the developer's handlers | 5 | 5 PASS, 0 other |
| REQ-21 | `explainKey`, `dump`, `status`, `remove`, `clear` and `prefetch` can be called from JS and return typed values | 6 | 6 PASS, 0 other |
| REQ-22 | Every new native method refuses null, a wrong type and a missing argument without crashing, on iOS and Android | 4 | 4 PASS, 0 other |
| REQ-23 | Time to first byte and prefetch speed are measured with the JS thread idle and busy, JS proxy against core, on an iOS simulator and an Android emulator; idle playback is not worse than the JS proxy | 5 | 5 PASS, 0 other |
| REQ-24 | In both host apps on both platforms the default core plays HLS and MP4, the developer's policy picks victims, the fallback event appears with JS busy, and the log, `dump` and `explainKey` show in the app | 6 | 6 PASS, 0 other |
| REQ-25 | The README, the release notes, the Rust README and a migration guide state the default, the removed options and their replacements, and what is not measured | 3 | 3 PASS, 0 other |
| REQ-26 | `reverseProxyURL` gives a core address for an MP4 address (`.mp4`, `.m4v`), so a player reaches the core's MP4 path with the default engine; other non-HLS addresses it cannot route stay refused with `UNSUPPORTED_URL` | 6 | 6 PASS, 0 other |
| REQ-27 | A `cache.protect` list of keys reaches the core, and a protected key is never listed as a candidate and never deleted by a reply or by the fallback | 5 | 5 PASS, 0 other |
| REQ-28 | When the app goes to the background or returns, the JS layer tells the core when it is ready, and the setting `prefetch.runInBackground` is documented as having no effect while the provider stops the server in the background | 4 | 4 PASS, 0 other |

REQ-28.1 is graded PASS only as the amended case; its pause at the end of the current file while the app is in the background is a recorded cut.

## The cut list and the known gaps

The gate agent accepted the cut list below (Cut-List Review answered `accept-cut-list`), and no ship-blocking item was overridden.

- QA-002 (qa, nice-to-have, highest carried risk): the first ranged read of an uncached MP4 holds about twice the file in memory (600 MiB file, 1.28 GB resident, measured on a Mac process); on a phone a large MP4 may run out of memory; not measured on a device; carry as the first item of the next cycle
- REQ-28.1 (requirement, recorded cut by decision-log entry 2): prefetch.runInBackground has no effect while the provider stops the server in the background; documented in the README, the migration guide, the changelog and the config comments; carry 'keep the core running in the background', to be decided with real-device evidence
- REQ-23 busy rows (requirement, not the bar): with the JS thread busy, iOS core prefetch speed is 125 against 187.5 segments/s for the JS proxy, and Android first byte is 21 against 20 ms; the pitch's benefit 'works better while JS is busy' is supported only for Android prefetch and not for iOS prefetch; idle figures meet the bar
- REQ-23 comparison caveat (discovered): the JS proxy wrote 3 of 10 segments and the core 10; the core's gain over round 1 comes from three changes whose effects were not measured apart; no gain is claimed in the documents
- QA-003 (qa): an inline config prop is re-sent to the core on every render, and a refused inline config calls onConfigError every render
- QA-004 (qa): an origin that answers an .mp4 address with an HLS playlist gets the playlist served raw and stored as .mp4
- QA-005 (qa): a 0-byte file named like a cache file, left by an earlier version, survives clear()
- QA-006 (qa): prefetch counts any non-empty string as accepted (not-a-url, ftp://, file://); they fail afterwards
- QA-007 (qa): a cachePolicy member inside config gives CONFIG_INVALID, not OPTION_REMOVED; a throwing getter or Proxy rejects with a plain Error with no code or field
- QA-001 remainder (qa): a cachePolicy object that fails isMemoryCachePolicyInterface is still ignored silently; QA-001 itself was fixed in round 3 attempt 2 and was not re-graded by the evaluator (REQ-16.7 to 16.9 are proved by T0 and jest only)
- latent (qa): the log's signed-name list misses hdnts, hdnea, jwt, sid, session, hmac, otp, ticket, bearer, pass, pwd and ';'-separated names; a token inside a file name appears in the log; no query reached a log line in the hunt
- S1 (discovered): a ranged request on an uncached MP4 waits for the whole download, so the first seek on a large uncached MP4 waits for the full download; not measured on a device
- S3 (discovered): prefetch of a master playlist follows only the first variant, so separate audio renditions are not cached by prefetch; key rules do not apply to a name a playlist taught the server
- REQ-24 oldest supported systems (requirement): the oldest-system cells are not accepted, no virtual device installed; real phones were not used
- REQ-26.6 (requirement): the jest case uses a URL subclass stub, never seen failing against the old code; the example/ device cells on iOS and Android are the proof
- hunt coverage (qa): every Release-build and on-device charter was not hunted; the hunt drove the core through its C entry points and the JS layer under Jest
- scope (risk): the parts add up to 8.75 weeks against an appetite of 8.5; A8, deleting the JS proxy code and the major version, is a later pitch by design (REQ-16 keeps it behind legacyJsProxy)

What the figures say about performance (virtual devices, median of 3, not like for like): idle prefetch speed in segments per second was 93.8 for the JS proxy and 344.8 for the core on Android, 68.2 and 303 on iOS; with the JS thread busy, 214.3 and 555.6 on Android and 187.5 and 125 on iOS (the core is slower on iOS). Idle time to first byte in milliseconds was 32 and 31 on Android, 34 and 17 on iOS. The eviction round trip measured about 300 ms against a 2000 ms timeout. No gain is claimed in the documents.

## What did not finish

Every slice is green. Not finished by requirement: the background behaviour of REQ-28 (cut), the device proof of the oldest systems in REQ-24, and the device measurement of QA-002 (memory on a large MP4).
