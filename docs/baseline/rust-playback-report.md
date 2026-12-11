# Rust playback: Release runs and size

Run on 2026-12-10, branch `feat/rust-playback`, from a working tree with uncommitted changes. Evidence
folders are under `artifacts/acceptance/`, which is not committed: they exist on the machine that ran
this.

No performance figure is recorded: there was no physical phone.

Devices:

- iOS simulator, iPhone 18 Pro Max, iOS 27.0
- Android emulator `RNCV_Root_API_36`, Android 16 (API 36), arm64-v8a

## The four cells

Release build with the core, `rustPlayback` on, local test origin. "Accepted" means play and seek held
through the core. It does not mean the full matrix of the stack profile was run (see "Not accepted:
never run in an app").

| cell | result | evidence | reason |
|---|---|---|---|
| `cli-ios` | accepted | `artifacts/acceptance/20261210T100335Z-rust-cli-ios` | - |
| `cli-android` | accepted | `artifacts/acceptance/20261210T100834Z-rust-cli-android` | - |
| `expo-ios` | accepted | `artifacts/acceptance/20261210T101034Z-rust-expo-ios` | - |
| `expo-android` | accepted | `artifacts/acceptance/20261210T101435Z-rust-expo-android` | - |

Command: `bash scripts/acceptance/rust-cells.sh <cell>`, one cell at a time.

### What each of the four showed

- A master playlist, MPEG-TS, fMP4 and byte-range video played, were sought, and played on. The player was
  given the `127.0.0.1` address of the core's port.
- Two screenshots of each of those four show different, non-blank video frames.
- The test origin's log shows the requests for their playlists and media, byte ranges included. No media
  file or range was asked for twice before the cache was cleared.
- The core's own log lines, read from logcat and the unified log, show it served them.
- No request reached the JavaScript proxy during the whole run, so no video byte of playback passed
  through JavaScript. List prefetch still downloads in JavaScript, as planned.
- No core log line held a full address or a query.
- Inside each app the self-signed origin was refused (`502 rncv-core: origin certificate refused`) and the
  public HTTPS stream's playlist was answered 200. The public stream was asked for, not played.
- The app was alive at the end, with no crash, no unhandled JavaScript error and no blocked or refused
  loopback request in its log.

### Also seen in each of the four

These are observations beside play and seek. The app called the library itself; **no button was tapped.**

- The cache status events `MISS` and `STALE-FALLBACK` reached the app, so the core's reports are read.
- After `clearCache`, `preCacheFor` fetched the first three segments and playing did not ask for them again.
- After `removeCachedVideo`, and again after `clearCache`, the video was fetched from the origin again.
- With the test origin cutting every connection, the MPEG-TS video played from disk.
- A pre-cached MP4 played and was sought from its file.

### The check fails when it should

- `bash scripts/acceptance/rust-cells.sh self-test` runs the judgement on made-up logs: it accepts a run
  through the core and refuses one served by the JavaScript proxy, one that never reached the proxy, one
  with the option off and one that did not finish.
- A real `cli-ios` run with the option off ended in FAIL
  (`artifacts/acceptance/20261210T100557Z-rust-cli-ios`): requests reached JavaScript and the core logged
  nothing.

### The demo screen

Launched with no argument, each of the four built apps stayed alive and showed the demo with the server
`ready` and the public stream on screen, option off
(`artifacts/acceptance/20261210T101706Z-rust-demo-launch`). This is a launch check, not an acceptance run
of the JavaScript proxy.

## Size of the finished core

Bytes the core adds to the Release app of `example/`, limit 3145728 (3 MB) per processor type.

| processor type | bytes added | verdict |
|---|---|---|
| Android armeabi-v7a | 1398289 | within |
| Android arm64-v8a | 2153485 | within |
| Android x86 | 2219745 | within |
| Android x86_64 | 2440245 | within |
| iOS arm64 | 1817477 | within |

Evidence: `artifacts/acceptance/20261210T101842Z-rust-final-size-android` and
`artifacts/acceptance/20261210T101924Z-rust-final-size-ios`. Commands:
`bash scripts/rust/final-check.sh size-android` and `size-ios`.

The client speaks HTTP/1.1 only. Adding HTTP/2 would grow these figures.

## Certificates: revocation on Android

Changed after the runs above, which accepted a revoked certificate that had a revocation list (CRL) only.
The platform verifier checks revocation only over OCSP and reports every certificate without a responder
as revoked. For that case the core now fetches the certificate's list and refuses when the list names it,
or when no current list signed by its issuer can be had. `rust/README.md` lists when that happens.

Run after the change, on an Android emulator:

| Check | Result | Evidence |
|---|---|---|
| Size added, largest is x86_64 at 2513693 of 3145728 bytes | within | `artifacts/acceptance/20261211T170831Z-rust-final-size-android` |
| Self-signed origin refused, public HTTPS stream accepted | pass | `artifacts/acceptance/20261211T170931Z-rust-cert-android` |
| Release app, React Native CLI | pass | `artifacts/acceptance/20261211T170945Z-rust-cli-android` |
| Release app, Expo | pass | `artifacts/acceptance/20261211T170402Z-rust-expo-android` |

The public stream's certificate named a revocation list and no OCSP responder when it was read on the
build machine, so its acceptance went through the new check.

**Not accepted:** no revoked certificate was tried on a device. The library's tests refuse one, with a
generated authority and list. No revoked certificate was tried on iOS, and the iOS apps were not run
again.

## What the core logs

One `APPLOG` line per event, tag `rncv-core` on Android and the unified log on iOS: server start and stop
(port), each request (identifier, status, host and file name), each download (identifier, host and file
name, bytes, kept or not) and a panic (source file and line). It logs in every build, Release included,
and there is no switch to silence it. Details are in [`rust/README.md`](../../rust/README.md).

The runs above read the start, request and download lines. The stop and panic lines were not read from a
device.

## Not accepted: never run in an app

| What | Reason |
|---|---|
| The "Rust playback" switch, the source buttons, the prefetch, remove and clear buttons, and the cache status line on screen | nothing on this machine taps the apps; the runs call the library directly |
| Switching the option while the app runs | the run starts with the option already on |
| Background then foreground, and a stop or start with requests in flight | not driven |
| Kill and reopen, including handing the stored range totals to the core after a relaunch | each run is one launch |
| Device network loss | only the test origin cut its connections |
| Provider re-render | not driven |
| Offline playback of fMP4 and byte-range video | only MPEG-TS was replayed offline |
| Removing or evicting a video while it downloads | videos were removed after they had played; nothing was evicted |
| Playing the public HTTPS stream through the core | only its playlist was asked for |
| The oldest supported iOS and Android versions | only the two devices above were used |
| A physical phone, and Android processor types other than arm64-v8a | no such device; the other types were built and measured only |
| `urlKeyExtractor` in an app, and an app built without the core with the option on | neither app has such a mode |

## Known limits

Found while building the earlier parts, most by reading the code, and not exercised by these runs.

- A segment being downloaded is held in memory until it and its readers are done. There is no size limit.
- Prefetching a byte-range playlist downloads the whole shared file.
- Prefetching a master playlist does not store its variant playlist, so a prefetched, never played master
  video does not play offline, with either proxy.
- Removing a master playlist takes its variants only if the core served the master since the app started.
- A prefetch still running when its video is removed can leave segment files that no entry lists.
- Eviction can pick a video whose download began since the core was last asked. It cancels it first.
- The core keeps file names per video for as long as the app runs, with no limit.
- Relative addresses of a redirected playlist resolve against the address asked for.
- For a playlist path holding `%2F` the two proxies ask for different addresses and do not share files.
- JavaScript proxy, option off: an `EXT-X-MAP` line with `BYTERANGE` after `URI` is rewritten wrongly.
- JavaScript proxy, option off: a prefetched, never played byte-range video does not play offline.
- JavaScript proxy: the answer to a `bytes=a-` request is stored under the whole file's name. The core
  would then serve that part as the whole file.
- The demo's `core:` line keeps the port of its first start, so after the server restarts it asks a port
  nobody listens on. Playback is not affected.
- React Native CLI apps must declare the verifier's Maven repository themselves (`rust/README.md`).
- The published package does not contain the core.
- `scripts/rust/build.sh` checks only some of the exported symbols.
- A first, cold run of the build-without-the-core check can exceed the time a single check is given.
- `scripts/rust/stop-check.sh without-core` no longer searches an APK through `unzip | grep -q`: it lists
  the entries first, then searches them, and it passed after that change
  (`artifacts/acceptance/20261210T110054Z-rust-without-core`). No stored run shows it failing on an APK
  that holds the core. `scripts/acceptance/lib.sh:92` and `scripts/acceptance/lan-refusal.sh:60` and `:155`
  use the same pipe form, `| grep -q` under `pipefail`; they are untested.
