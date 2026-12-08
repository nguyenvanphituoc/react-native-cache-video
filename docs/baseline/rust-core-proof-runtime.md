# Runtime checks: stop and network refusal

Observed on 2026-12-08. The checkout at that time (branch `feat/rust-core-proof`, with uncommitted
changes) is listed in `20261208T044637Z-stop-check-jest/git-state.txt`.

The app is the `example/` Release build for the iOS simulator
(`20261208T044258Z-cli-ios/result.txt`). Simulator A is an iPhone 18 Pro and simulator B an
iPhone 18 Pro Max, both iOS 27.0 (`20261208T044637Z-stop-check-jest/simulators.txt`).

Folder names below are under `artifacts/acceptance/`. They are local evidence and are not committed.

| Check | Result |
|---|---|
| Stop check, iOS: a waiting request is answered 503 and the server comes back | pass |
| Network refusal, iOS: the proxy is not reachable at the Mac's network address | pass |
| Stop check, Android | not accepted: not run, these observations are iOS only; in source the button is shown on iOS only (`example/src/components/StopCheck.tsx`) |
| Network refusal, Android | not accepted: not run, these observations are iOS only |

## Stop check

Command: `bash scripts/acceptance/stop-check.sh`, exit 0. Evidence: `20261208T044640Z-stop-check`
(`run.log` holds the command, its output and the launch arguments).

Seen:

- outcome stored by the app: `{"ok":true,"status":503,"serverReadyAgain":true}`
- the proxy's request for the playlist reached the script's listener on the Mac, which accepts and
  never replies (`origin.log`)
- the app was still running, and the restarted server answered 400 on `127.0.0.1` to a request
  with no origin
- on screen: `waiting request answered 503; server ready again` (`screen.png`)

Also observed:

- `bash scripts/acceptance/stop-check.sh --default-origin`, exit 0
  (`20261208T044907Z-stop-check`): the same stored outcome with no origin argument
  (`run.log`). In that case the source falls back to the button's address, `192.0.2.1`, which is
  reserved for documentation (`example/src/components/StopCheck.tsx`).
- Video after the check (`20261208T044927Z-stop-check-frames`): in a separate launch with a silent
  listener, screenshots 21 and 29 seconds after launch show two different video frames under the
  line `waiting request answered 503; server ready again`.
- The check can fail (`20261208T044958Z-stop-check-refused-origin`): with an origin that refuses
  the connection, the stored outcome was `ANSWERED_EARLY` and the screen read
  `stop check failed: answered 502 before the stop`.
- `yarn jest src/__tests__/stop-check.test.ts`: 10 of 10 passed; `jest.json` and `jest.log` in
  `20261208T044637Z-stop-check-jest` name each case.

The "Run stop check" button: the scripts do not tap it, they start the check with the launch
argument `-RNCV_RUN_STOP_CHECK 1`. `20261208T041539Z-stop-button-tap` holds two screenshots reported
to follow one tap by hand, made outside the scripts on simulator A. They were taken before the build
named above (`20261208T044258Z-cli-ios`), and they do not show the tap itself. `after-tap.png` shows
`waiting request answered 503; server ready again` and the server ready on port 50669, with no video
picture. `video-back.png` shows the same text with a picture in the video area. These do not show
that the video was playing: playback after a tap is not accepted.

Limits:

- The check needs an origin that stays silent: an origin that refuses the connection is answered
  early (`20261208T044958Z-stop-check-refused-origin`). A network that rejects `192.0.2.1` itself
  was not tried.
- One simulator and one system version. Not a real device.

## Network refusal

Command: `bash scripts/acceptance/lan-refusal.sh`, exit 0. Evidence: `20261208T044704Z-lan-refusal`.
The Mac's network address was `<mac-lan-ip>`.

Seen, in this order:

| Step | Seen |
|---|---|
| Listeners of the app (`lsof`) | `127.0.0.1:57412` and `[::1]:57412`, nothing else |
| Control: `127.0.0.1:57412` from the Mac | 400 |
| `<mac-lan-ip>:57412` from the Mac | connection refused (curl exit 7, `curl-network.txt`) |
| Control again | 400 |
| Safari on simulator B, `127.0.0.1` | `Bad Request` (`safari-loopback.png`) |
| Safari on simulator B, `<mac-lan-ip>` | "Safari can't open the page because it couldn't connect to the server." (`safari-network.png`) |

The script's failures:

- `NO_LISTENER`, exit 1, with `--no-launch`, when the script found no listening port of the app
  (`20261208T044925Z-lan-refusal`).
- `NO_NETWORK_ADDRESS`, exit 1, with `--lan ""` (`20261208T044927Z-lan-refusal`).
- A wider bind and an answer at the network address: not accepted as observed with the app.
  `20261208T042805Z-lan-refusal` (`WIDE_BIND`, `*:12345`) and `20261208T042806Z-lan-refusal`
  (`NETWORK_ANSWERED`, where `curl-network.txt` says the answer was injected) show that those two
  codes fire; neither is taken as an observation of this app being reachable.

Limits: a simulator check, iOS only, not a second device over Wi-Fi. Simulator B reached the app on
simulator A at `127.0.0.1`, so the two simulators do not stand for two machines on a network.
