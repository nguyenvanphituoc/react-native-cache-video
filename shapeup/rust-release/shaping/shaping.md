---
shaping: true
feature: "[[rust-release]]"
status: shaped
appetite: ~4 weeks
---

# Rust release (Rust programme, pitch 3) — Shaping

> Sources: programme table in `shapeup/rust-proxy-foundation/shaping/shaping.md`; the `rust-playback`
> pitch (branch `feat/rust-playback`), which gives this pitch REQ-023, REQ-024, REQ-030, REQ-036,
> REQ-046 to REQ-049 and REQ-051 of a feature breakdown kept outside the repository (text not seen here);
> `docs/baseline/rust-go-no-go.md`; `docs/baseline/rust-proxy-foundation-baseline.md`; the Security
> section of `README.md`; `.github/workflows/publish.yml`.
> Drafted 2026-12-10. Bet by the maintainer on 2026-12-12, with testing on virtual devices only (see
> "At betting").

## Entry condition

`rust-playback` is built and its checks pass. It stays on an integration branch, as an option that is
off by default, with the JavaScript proxy unchanged; this pitch merges it.

## Problem Frame

The new proxy reaches no user: it is not in the published package, and nothing has run on a real
phone. Another app on the same device that finds the port can still fetch addresses through the app
or read a cached video. Nobody has measured whether the new proxy is better than the old one.

## Appetite

~4 weeks. Rough split: 1 week packaging,
1 week protection and publishing, 1 week phones and security test, 1 week fixes and release.

## Requirements

- R0: Another app on the same device cannot use the proxy to fetch an address or read a cached video.
- R1: A consumer installs the package and builds with no Rust toolchain, in a React Native CLI app and an Expo app, on iOS and Android.
- R2: Release builds of both host apps play from the core on both platforms, with Android code minification on, on the oldest supported and the newest system.
- R3: Playback, seeking and refusal of a bad certificate are observed on an iOS simulator and an Android emulator.
- R4: A security test by an agent that did not write the code is recorded, each finding fixed or accepted in writing. It is not recorded as a test by an independent person.
- R5: A comparison with the current JavaScript proxy is recorded on the iOS simulator and the Android emulator, labelled as virtual-device figures: time to first byte, JavaScript memory while scrolling, peak memory on 1080p HLS, cache hit rate, start time.
- R6: The published binaries are built by continuous integration from the release tag.
- R7: The version number and release notes state every behaviour change, and the Security section matches what ships.
- R8: A request for a private or loopback origin is refused.
- R9: The core limits response size, open connections and waiting time.

## At betting (2026-12-12)

The maintainer's instruction: test on virtual devices only; real phones are not needed yet.

- R3 and R5 are on virtual devices. A real iPhone and a real Android phone are cut and remain open.
- R4 had no tester named. An agent that did not write the code is a proposal, which the maintainer can
  overrule; a test by a person remains open.
- R2: a system version with no virtual device on the build machine is reported not accepted, with the reason.
- R6 and A6 are prepared only. Merging into the main branch, tagging, creating a release and publishing to
  npm are not part of the build: each waits for the maintainer.
- The items under "Carried from pitch 2" are in scope.

## Rabbit Holes

- RH1: Publishing runs on a Linux runner today; the iOS framework needs a macOS runner, and npm accepts the publish only from the workflow file it already trusts.
- RH2: Package size. Binaries for every processor type are in one package; record the download size before releasing.
- RH3: The secret changes the proxy address on every start. Apps that stored an old address must re-resolve, as they already do after a restart. The cache key must not include the secret.
- RH4: Expo prebuild may not resolve the certificate verifier's Android component (noted in the spike, never built).
- RH5: Security work growing into content protection. This is a cache, not DRM.
- RH6: A tuning cycle opened by the comparison — record the numbers; tuning is a new pitch unless a number is worse than today.

## No-goes

- Encrypting cached files.
- The cache index in Rust (pitch 4).
- New features: MP4 through the proxy, prefetch in the core, a native network client (pitch 5).
- Replacing the TurboModule with a binding generator.

## Selected Shape — Protect, package, prove on phones, then publish

Rationale: the secret and the packaging change what is tested, so both come before the security test.
Rejected: release first as opt-in and protect later (ships the known gap to new code).

### Parts

- A1 Secret per start — the proxy address carries a secret made at each start; a request without it is refused.
- A2 Packaging — prebuilt iOS framework and Android libraries inside the package, wired through the podspec, Gradle and the Expo plugin.
- A3 Release pipeline — continuous integration builds the binaries from the tag and publishes.
- A4 Limits and default — refuse private and loopback origins, apply the limits, and settle whether Rust playback becomes the default. The JavaScript proxy stays.
- A5 Acceptance — release matrix, phone runs, security test, comparison.
- A6 Release — version, changelog, README.

## Fit Check

| R# | Requirement | Covered by | Status |
|----|-------------|------------|--------|
| R0 | Other apps cannot use the proxy | A1 | ✅ |
| R1 | No Rust toolchain for consumers | A2 | ✅ |
| R2 | Release matrix | A5 | ✅ |
| R3 | Real phones | A5 | ⚠️ no phone available so far |
| R4 | Security test | A5 | ⚠️ no tester named, no test plan |
| R5 | Comparison | A5 | ⚠️ the 0.5.1 and 0.5.2 baseline cells all read "not measured" |
| R6 | Built from the tag | A3 | ✅ |
| R7 | Honest version and notes | A6 | ✅ |
| R8 | Private origins refused | A4 | ✅ |
| R9 | Limits | A4 | ✅ |

## Decisions before betting

Answered by the maintainer on 2026-12-10 by taking the proposals:

| ID | Question | Decision |
|----|----------|----------|
| D1 | Add the secret? | Yes: it is the one gap the Security section names. |
| D2 | Does Rust playback become the default in this release? | No: stay opt-in until it has run in real apps. |
| D4 | Which numbers are good enough? | At least no worse than the current proxy on each of the five. |
| D5 | Which phones? | One iPhone and one mid-range Android. |

D3 and the phone date were open at drafting; "At betting" answers them for this pitch.

## Carried from pitch 2

Found while `rust-playback` was built (`shapeup/rust-playback/REPORT.md`).

- Android revocation for certificates with a revocation list only: the gap was rejected, and the core now
  fetches the list and refuses when it cannot (`rust/README.md`). For the security test: a revoked
  certificate on a device, and a network that blocks plain HTTP.
- By reading, not run: the JavaScript proxy can keep the answer to a `bytes=a-` request under the whole
  file's name, and the core would then serve that part as the whole file.
- On iOS `rustStart()` called with no argument ends the app.
- A React Native CLI app must declare the certificate verifier's Maven repository itself, which R1 has to
  remove or document.
- Size: the largest addition is 2513693 of 3145728 bytes (Android x86_64), before the secret and limits.
- R8 refuses loopback origins, which includes the local test origin: the checks need an allowance.

## Unknowns → Spike Needed?

None.
