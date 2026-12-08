# Release runs of both host apps

Runs of `bash scripts/acceptance/release-cells.sh <cell>` on 2026-12-08. Folder names below are under
`artifacts/acceptance/` (not committed) and carry the UTC start time. The stored files do not record
the branch or commit that was built.

- iOS: simulator model `iPhone19,2` on iOS 27.0, Xcode 27.2 (`build.log`).
- Android: an emulator with API level 36 (`logcat-all.log`). The emulator log in
  `20261208T025505Z-cli-android` names the `Pixel_6_Pro` image.

| Cell | Verdict | What the stored run shows |
|---|---|---|
| `cli-ios` (`example/`, iOS) | pass | `20261208T043651Z-cli-ios`: alive 35 s after launch; two different video frames and `cache server: ready :51162`; 30 media files cached; no new crash report, no JavaScript error or blocked loopback request matched in the log |
| `cli-android` (`example/`, Android) | **not accepted** | The newest stored run, `20261208T033154Z-cli-android`, passed the script's checks (alive 36 s, two different video frames, `ready :59267`, 5 media files cached), but its screenshots show the readiness text under the status bar, so it is not the layout now in `example/src/App.tsx`. Android is not run again here, by the maintainer's decision |
| `expo-ios` (`example-expo/`, iOS) | pass | `20261208T043840Z-expo-ios`: alive 35 s after launch; two different video frames and `ready :58044`; 38 media files cached; no new crash report, no JavaScript error or blocked loopback request matched in the log |
| `expo-android` (`example-expo/`, Android) | pass | `20261208T033416Z-expo-android`: alive 36 s after launch; two different video frames and `ready :58872`; 5 media files cached; no crash, ANR, JavaScript error or blocked loopback request matched in the log. No later Android run was made |

## Other checks

- **The Android check can fail.** `20261208T031649Z-cli-android` ended in FAIL: a blank or flat
  player area and no media file cached. Its `device.log` holds
  `CLEARTEXT communication to 127.0.0.1 not permitted`. The loopback check of that run did not match
  the line; the pattern now in the script does. What was changed in the app to cause this failure is
  **not accepted**: no stored file records it.
- **Fault runs on iOS.** `20261208T042616Z-cli-ios` and `20261208T042617Z-cli-ios` ended in FAIL.
  Their logs hold lines marked `injected` (a build failure, and a refused loopback connection), so
  neither is counted as a run of the app. The second also reports the process gone; the cause of that
  is not established.
- **Debug builds still reach Metro: not accepted.** No stored file shows a Debug build of either app
  on either platform. The script builds Release only, and Android is not run here.

## Not covered by these runs

- Oldest supported systems: **not accepted**, no stored run. Only the systems above were used.
- Provider re-render, background then foreground, network loss, kill and reopen: **not accepted**,
  these runs do not exercise them.
- The video is a public stream (`test-streams.mux.dev`), so a run needs the network. Whether each
  segment is fetched from the origin only once: **not accepted**, not checked.
- A fresh Expo prebuild for `expo-ios`: **not accepted** for the run in the table. Its folder holds no
  `prebuild.log`; the native folder was reused. The last stored iOS prebuild log is in
  `20261208T031205Z-expo-ios`.
- The Android top padding in `example/src/App.tsx`: **not accepted**, no stored Android run shows it.
  On iOS the readiness text is clear of the status bar in `20261208T043651Z-cli-ios`.
