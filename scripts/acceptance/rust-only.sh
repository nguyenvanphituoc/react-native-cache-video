#!/usr/bin/env bash
# The cells of the Rust core as the default engine, in a Release build of one
# host app on one virtual device. One platform and one app at a time.
#
#   rust-only.sh android|ios example|example-expo
#
# Three launches of the app (see example/src/components/CoreOnlyPanel.tsx):
#   removed   `delegate` is passed to `configure`: the banner shows OPTION_REMOVED
#   main      the default core plays HLS and MP4 (the MP4 through reverseProxyURL:
#             its address is on the core port and the core logs the request); a
#             limit of 2 videos and a policy in the app pick the victims, and a
#             protected video is kept; the JavaScript thread is kept busy and
#             the fallback event appears; the log, `dump` and `explainKey` show on
#             the screen; the script sends the app to the background and brings it
#             back
#   verify    the app is killed and opened again: the cache is still there and
#             plays with the origin stopped
# A Release build only: a Debug build is never evidence. Nothing is downloaded.
#
# The outcome of each observation is written to artifacts/release/rust-only-<app>-<platform>.json
# and docs/baseline/rust-only-matrix.md is written from the four files that exist.
# A cell that could not be run is `not accepted` there, with the reason.
#
# Run one cell at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: every observation holds. Exit 1: one does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

REPORT_ONLY=0
[ "${1:-}" = "report" ] && REPORT_ONLY=1
PLATFORM="${1:-}"
APP="${2:-}"
if [ "$REPORT_ONLY" = 0 ]; then
  case "$PLATFORM" in android | ios) ;; *) PLATFORM="" ;; esac
  case "$APP" in example | example-expo) ;; *) APP="" ;; esac
  if [ -z "$PLATFORM" ] || [ -z "$APP" ]; then
    echo "usage: rust-only.sh android|ios example|example-expo   (or: rust-only.sh report)" >&2
    exit 2
  fi
fi

CELL="rust-only-$APP-$PLATFORM"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
[ "$REPORT_ONLY" = 1 ] || mkdir -p "$EVIDENCE" "$REPO/artifacts/release" || exit 2
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
[ "$REPORT_ONLY" = 1 ] || note "evidence in ${EVIDENCE#"$REPO"/}"

RESULT_JSON="$REPO/artifacts/release/rust-only-$APP-$PLATFORM.json"
# longest wait for one launch to finish, in seconds
RUN_LIMIT=240

ORIGIN_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  [ -z "$ADB_SERIAL" ] || "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
  restore_core
}
trap cleanup EXIT
trap 'exit 2' INT TERM

# not_run <reason>: the whole cell is not accepted, and the matrix says why
not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  node -e '
    const fs = require("fs");
    const [out, reason, evidence] = process.argv.slice(1);
    fs.writeFileSync(out, JSON.stringify({ notRun: reason, evidence, measured: new Date().toISOString().slice(0, 10) }, null, 2));
  ' "$RESULT_JSON" "$*" "${EVIDENCE#"$REPO"/}"
  write_matrix
  exit 2
}

start_origin() {
  # $1: the log of this launch
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    not_run "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$1" >"$1.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$1" 2>/dev/null; do
    if ! kill -0 "$ORIGIN_PID" 2>/dev/null || [ "$waited" -ge 20 ]; then
      ORIGIN_PID=""
      not_run "the test origin did not start (are ports 8898 and 8899 free?)"
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
}

stop_origin() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  wait "$ORIGIN_PID" 2>/dev/null
  ORIGIN_PID=""
}

# wait_step <log> <step> <seconds> <command that succeeds while the app is alive>
wait_step() {
  local log="$1" step="$2" limit=$((SECONDS + $3))
  shift 3
  while [ "$SECONDS" -lt "$limit" ]; do
    grep -qE "\"step\":\"($step)\"" "$log" && return 0
    "$@" || return 1
    sleep 1
  done
  return 1
}

# --- the apps -------------------------------------------------------------------

DEVICE=""
PACKAGE=""
BUNDLE=""
EXE=""
PRODUCT=""
APK=""

prepare_android() {
  local droid="$REPO/$APP/android" properties
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for Android does not build (see rust-build.log)"
  if [ "$APP" = example-expo ]; then
    expo_prebuild android || not_run "expo prebuild for Android failed (see prebuild.log)"
    properties="$droid/gradle.properties"
    grep -q '^android.enableMinifyInReleaseBuilds=' "$properties" ||
      printf '\nandroid.enableMinifyInReleaseBuilds=true\n' >>"$properties"
    sed -i '' 's/^android.enableMinifyInReleaseBuilds=.*/android.enableMinifyInReleaseBuilds=true/' "$properties"
  fi
  android_app_build "$APP" arm64-v8a "$EVIDENCE/build.log" ||
    not_run "the Android Release build of $APP failed (see build.log)"
  APK="$droid/app/build/outputs/apk/release/app-release.apk"
  unzip -l "$APK" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    not_run "the APK does not hold the core"
  PACKAGE="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"
  DEVICE="$(android_device | tail -1)"
  [ -n "$DEVICE" ] || not_run "no Android emulator could be booted"
  ADB_SERIAL="$DEVICE"
  "$ADB" -s "$DEVICE" uninstall "$PACKAGE" >/dev/null 2>&1
  "$ADB" -s "$DEVICE" install "$APK" >"$EVIDENCE/install.log" 2>&1 ||
    not_run "install failed (see install.log)"
  "$ADB" -s "$DEVICE" shell input keyevent KEYCODE_WAKEUP
  "$ADB" -s "$DEVICE" shell wm dismiss-keyguard >/dev/null 2>&1
  "$ADB" -s "$DEVICE" logcat -G 8M >/dev/null 2>&1
}

prepare_ios() {
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for iOS does not build (see rust-build.log)"
  DEVICE="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  DEVICE="$(RNCV_IOS_UDID="$DEVICE" ios_device)" || not_run "no iOS simulator could be booted"
  if [ "$APP" = example-expo ]; then
    expo_prebuild ios || not_run "expo prebuild for iOS failed (see prebuild.log)"
  fi
  ios_app_build "$APP" iphonesimulator with "$EVIDENCE/build.log" ||
    not_run "the iOS Release build of $APP failed (see build.log)"
  PRODUCT="$(ios_app_product "$APP" iphonesimulator with)"
  BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$PRODUCT/Info.plist")"
  EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$PRODUCT/Info.plist")"
  [ -f "$PRODUCT/main.jsbundle" ] && grep -qaF 'rncv-core:' "$PRODUCT/$EXE" ||
    not_run "the app has no JavaScript bundle or does not hold the core"
  xcrun simctl uninstall "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$DEVICE" "$PRODUCT" || not_run "install failed"
}

# --- one launch -----------------------------------------------------------------

PID=""
SINCE=""

# stop_app
stop_app() {
  if [ "$PLATFORM" = android ]; then
    "$ADB" -s "$DEVICE" shell am force-stop "$PACKAGE"
  else
    xcrun simctl terminate "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  fi
}

# launch <step> <extra query, e.g. removed=1>: PID is the process
launch() {
  local step="$1" extra="${2:-}"
  stop_app
  if [ "$PLATFORM" = android ]; then
    "$ADB" -s "$DEVICE" reverse tcp:8899 tcp:8899 >/dev/null || not_run "adb reverse failed"
    "$ADB" -s "$DEVICE" logcat -c
    "$ADB" -s "$DEVICE" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://core-only?step=$step&$extra'" \
      >"$EVIDENCE/launch-$step.log" 2>&1
    PID="$("$ADB" -s "$DEVICE" shell pidof "$PACKAGE" | tr -d '\r')"
  else
    SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
    local args=(-RNCV_CORE_ONLY 1 -RNCV_STEP "$step")
    case "$extra" in removed=1) args+=(-RNCV_REMOVED 1) ;; esac
    PID="$(xcrun simctl launch "$DEVICE" "$BUNDLE" "${args[@]}" | awk -F': ' '{print $2}')"
  fi
  [ -n "$PID" ]
}

alive() {
  if [ "$PLATFORM" = android ]; then
    [ "$("$ADB" -s "$DEVICE" shell pidof "$PACKAGE" | tr -d '\r')" = "$PID" ]
  else
    kill -0 "$PID" 2>/dev/null
  fi
}

shot() {
  if [ "$PLATFORM" = android ]; then
    "$ADB" -s "$DEVICE" exec-out screencap -p >"$1"
  else
    xcrun simctl io "$DEVICE" screenshot "$1" >/dev/null 2>&1
  fi
}

# collect <step>: the device log of this launch, and the core's lines in it
collect() {
  if [ "$PLATFORM" = android ]; then
    "$ADB" -s "$DEVICE" logcat -d -v threadtime >"$EVIDENCE/device-$1.log"
    grep -F 'APPLOG ' "$EVIDENCE/device-$1.log" | grep -F rncv-core >"$EVIDENCE/core-$1.log"
  else
    xcrun simctl spawn "$DEVICE" log show --start "$SINCE" --style compact --info \
      --predicate "process == \"$EXE\"" >"$EVIDENCE/device-$1.log" 2>/dev/null
    grep -F 'APPLOG ' "$EVIDENCE/device-$1.log" >"$EVIDENCE/core-$1.log"
  fi
}

background_then_foreground() {
  if [ "$PLATFORM" = android ]; then
    "$ADB" -s "$DEVICE" shell input keyevent KEYCODE_HOME
    sleep 6
    "$ADB" -s "$DEVICE" shell monkey -p "$PACKAGE" -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1
  else
    xcrun simctl launch "$DEVICE" com.apple.Preferences >/dev/null 2>&1
    sleep 6
    xcrun simctl launch "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  fi
}

run_launches() {
  local log

  # 1. a removed option is refused and the banner says so
  log="$EVIDENCE/origin-removed.log"
  start_origin "$log"
  launch removed "removed=1" || not_run "the app did not launch (see launch-removed.log)"
  note "removed: launched (pid $PID)"
  wait_step "$log" "done|failed" 60 alive
  sleep 2
  shot "$EVIDENCE/screen-removed.png"
  collect removed
  stop_origin

  # 2. the main run
  log="$EVIDENCE/origin-main.log"
  start_origin "$log"
  launch main || not_run "the app did not launch (see launch-main.log)"
  note "main: launched (pid $PID)"
  MAIN_PID="$PID"
  if wait_step "$log" "bgfg-ready|failed" "$RUN_LIMIT" alive; then
    sleep 1
    shot "$EVIDENCE/screen-main.png"
    if grep -q '"step":"bgfg-ready"' "$log"; then
      note "main: background then foreground"
      background_then_foreground
      wait_step "$log" "done|failed" "$RUN_LIMIT" alive
    fi
  fi
  alive && MAIN_ALIVE=1 || MAIN_ALIVE=0
  sleep 2
  shot "$EVIDENCE/screen-main-end.png"
  collect main
  stop_origin

  # 3. a kill and a reopen: the cache is still there
  log="$EVIDENCE/origin-verify.log"
  start_origin "$log"
  stop_app
  launch verify || not_run "the app did not launch again (see launch-verify.log)"
  note "verify: opened again after a kill (pid $PID)"
  wait_step "$log" "done|failed" 90 alive
  sleep 2
  shot "$EVIDENCE/screen-verify.png"
  collect verify
  stop_origin
  stop_app
}

# --- the observations -----------------------------------------------------------

# judge: reads origin-*.log, writes observations into RESULT_JSON, prints PASS/FAIL
judge() {
  node - "$EVIDENCE" "$CELL" "$RESULT_JSON" "$PLATFORM" "$APP" "${MAIN_ALIVE:-0}" "${EVIDENCE#"$REPO"/}" <<'JS'
const [folder, cell, out, platform, app, mainAlive, evidence] = process.argv.slice(2);
const fs = require('fs');
const lines = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
// the core's own log lines of one launch, as the device log holds them
const coreLines = (run) =>
  lines(`core-${run}.log`)
    .map((line) => json(line.slice(line.indexOf('APPLOG ') + 7)))
    .filter(Boolean);
const reports = (run) =>
  lines(`origin-${run}.log`)
    .map(json)
    .filter((line) => line?.report)
    .map((line) => ({ ...line.report, ts: line.ts }));
const removed = reports('removed');
const main = reports('main');
const verify = reports('verify');
const find = (list, step, test = () => true) => list.find((report) => report.step === step && test(report));
const played = (list, source) => find(list, 'played', (report) => report.source === source && report.ok === '1');
const screen = (name) => fs.existsSync(`${folder}/${name}`) && fs.statSync(`${folder}/${name}`).size > 0;

const policy = find(main, 'policy');
const fallback = find(main, 'fallback');
const log = find(main, 'log');
const dump = find(main, 'dump');
const explain = find(main, 'explain');
const bgfg = find(main, 'bgfg');
const banner = find(removed, 'banner');
const verifyDump = find(verify, 'verify-dump');
const verifyDone = find(verify, 'verify-done');
const mp4Core = find(main, 'mp4-core');
const protect = find(main, 'protect');
const appstate = find(main, 'appstate');
const roundtrip = main.filter((report) => report.step === 'roundtrip');

const failed = (list) => find(list, 'failed')?.error;
const why = (list, problem) => problem || (failed(list) ? `the app reported: ${failed(list)}` : 'no report');
const observations = {
  'hls plays': played(main, 'hls') ? '' : why(main, 'HLS did not play through the core'),
  'mp4 plays': played(main, 'mp4') ? '' : why(main, 'MP4 did not play through the core'),
  // REQ-24.6: the player's address is the core's, and the core logged the request for it
  'mp4 through the core': !mp4Core
    ? why(main, '')
    : Number(mp4Core.onCore) !== 1
      ? 'the address the player got for the MP4 is not on the core port'
      : Number(mp4Core.requests) < 1
        ? 'the log of the core holds no request for video.mp4'
        : '',
  'policy picks victims': !policy
    ? why(main, '')
    : Number(policy.calls) < 1
      ? 'the policy of the app was never asked'
      : Number(policy.gone) !== 1
        ? `the victims ${policy.victims} are still in the index`
        : Number(policy.held) !== 1
          ? `the index kept more than 2 videos: ${policy.kept}`
          : '',
  // REQ-27: the video used longest ago, which the fallback would take first, is protected
  'protect keeps a video': !protect
    ? why(main, '')
    : !protect.guarded
      ? 'no video was cached to protect'
      : Number(protect.held) !== 1
        ? `the protected video ${protect.guarded} is gone from the index`
        : Number(protect.entries) > Number(protect.limit)
          ? `no eviction made room: ${protect.entries} videos for a limit of ${protect.limit}`
          : '',
  'fallback event with js busy': !fallback
    ? why(main, '')
    : Number(fallback.seen) !== 1
      ? 'no policy_fallback event reached onLog after the JavaScript thread was busy'
      : '',
  'log shown': !log ? why(main, '') : Number(log.events) > 0 && Number(log.requests) > 0 ? '' : 'the log of the screen held no request event',
  'dump shown': !dump ? why(main, '') : Number(dump.entries) > 0 ? '' : 'the index list of the screen was empty',
  'explainkey shown': !explain
    ? why(main, '')
    : explain.rule === 'none' || Number(explain.same) !== 1
      ? `explainKey named no rule or a different key (rule ${explain.rule})`
      : '',
  'option removed banner': !banner ? why(removed, '') : banner.code === 'OPTION_REMOVED' ? '' : `the banner shows ${banner.code}`,
  'background then foreground': !bgfg
    ? why(main, '')
    : !/background/.test(bgfg.states) || bgfg.states.lastIndexOf('active') < bgfg.states.indexOf('background')
      ? `the app saw the states ${bgfg.states}`
      : bgfg.server !== 'ready' || Number(bgfg.entries) < 1
        ? `after foreground the server is ${bgfg.server} and the index lists ${bgfg.entries}`
        : !played(main, 'after-foreground')
          ? 'the cached video did not play after the foreground'
          : !appstate
            ? 'the app state was not reported to the core'
            : Number(appstate.failed) !== 0
              ? 'reportAppState was refused (app_state_failed in the log)'
              : '',
  'kill and reopen': !verifyDump
    ? why(verify, '')
    : Number(verifyDump.entries) < 1
      ? 'the index listed nothing after the kill'
      : Number(verifyDone?.played) === 1
        ? ''
        : 'the cached video did not play again with the origin stopped',
};

let failures = 0;
const result = { measured: new Date().toISOString().slice(0, 10), evidence, observations: {}, roundtrip: [] };
const check = (name, problem) => {
  failures += problem ? 1 : 0;
  result.observations[name] = problem ? { result: 'not accepted', reason: problem } : { result: 'accepted' };
  console.log(`${problem ? 'FAIL' : 'PASS'} ${cell} ${name}${problem ? `: ${problem}` : ''}`);
};
for (const [name, problem] of Object.entries(observations)) {
  check(name, problem);
}
// the screen of the app is looked at by a person; the files must exist
const screens = ['screen-main.png', 'screen-removed.png'].filter((name) => !screen(name));
check('screens saved', screens.length ? `missing ${screens.join(', ')}` : '');
check('app alive after the main run', mainAlive === '1' ? '' : 'the process was gone at the end of the main run');
// not a condition: the device log of an iOS simulator does not always hold the core's request lines
result.mp4DeviceLogRequests = coreLines('main').filter((line) => line.event === 'request' && String(line.resource).endsWith('/video.mp4')).length;
result.roundtrip = roundtrip.map((report) => ({ ms: Number(report.ms), requests: Number(report.requests), answered: Number(report.answered), timeout: Number(report.timeout) }));
fs.writeFileSync(out, JSON.stringify(result, null, 2));
process.exit(failures ? 1 : 0);
JS
}

# --- the matrix -----------------------------------------------------------------

write_matrix() {
  node - "$REPO" <<'JS'
const [repo] = process.argv.slice(2);
const fs = require('fs');
const OBSERVATIONS = [
  'HLS plays',
  'MP4 plays',
  'MP4 through the core',
  'policy picks victims',
  'protect keeps a video',
  'fallback event with JS busy',
  'log shown',
  'dump shown',
  'explainKey shown',
  'option removed banner',
  'background then foreground',
  'kill and reopen',
];
const load = (app, platform) => {
  try {
    return JSON.parse(fs.readFileSync(`${repo}/artifacts/release/rust-only-${app}-${platform}.json`, 'utf8'));
  } catch {
    return undefined;
  }
};
const cells = [];
const observations = [];
for (const app of ['example', 'example-expo']) {
  for (const platform of ['android', 'ios']) {
    const data = load(app, platform);
    const name = `core-only ${app} ${platform}`;
    const all = data?.observations ? Object.values(data.observations) : [];
    const accepted = all.length > 0 && all.every((value) => value.result === 'accepted');
    const reason = data?.notRun
      ? `not run: ${data.notRun} (${data.evidence})`
      : data
        ? `an observation did not hold, see below (${data.evidence})`
        : 'not run on this machine yet';
    cells.push(`| ${name} | ${app} | ${platform} | newest | ${accepted ? 'accepted' : 'not accepted'} | ${accepted ? data.evidence : reason} |`);
    cells.push(`| ${name} | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`);
    for (const what of OBSERVATIONS) {
      const found = data?.observations?.[what.toLowerCase()];
      const row = found
        ? found.result === 'accepted'
          ? `| ${what} | ${app} | ${platform} | accepted | ${data.evidence} |`
          : `| ${what} | ${app} | ${platform} | not accepted | ${found.reason} |`
        : `| ${what} | ${app} | ${platform} | not accepted | ${data?.notRun ? `the cell was not run: ${data.notRun}` : 'the cell was not run'} |`;
      observations.push(row);
    }
  }
}
const text = `# The Rust core as the default engine: device matrix

Release builds of \`example/\` and \`example-expo/\` on an iOS simulator and an Android emulator, one cell at a
time (\`bash scripts/acceptance/rust-only.sh <platform> <app>\`), both apps passing the same \`config\` from
\`CoreOnlyPanel.tsx\`: a limit of 2 videos and a policy function of the app. A Debug build is never evidence. A cell
that could not be run is \`not accepted\` with the reason, never a pass. The evidence folders are in
\`artifacts/acceptance/\` and are not committed.

## Cells

| cell | app | platform | system | result | evidence or reason |
|---|---|---|---|---|---|
${cells.join('\n')}

## Observations

| observation | app | platform | result | evidence or reason |
|---|---|---|---|---|
${observations.join('\n')}
| real iPhone and Android phone | | | not accepted | cut at betting: virtual devices only |

## Limits

- Virtual devices only; no real phone was used.
- The oldest supported systems are not run: no virtual device of them is installed.
- An MP4 plays through \`reverseProxyURL\`: the player gets an address on the core port and the app's log shows the
  core's request for it (\`MP4 through the core\`). Which ranges the player asked for is not read; the core's range
  handling and single flight are covered by \`cargo test --test mp4\`.
- The screen is observed by screenshots (\`screen-main.png\`) and by what the app reports from what it renders; the
  figures of \`docs/baseline/rust-only-perf.md\` are measured by \`scripts/acceptance/rust-compare.sh\`.
`;
fs.writeFileSync(`${repo}/docs/baseline/rust-only-matrix.md`, text);
JS
}

# --- run ------------------------------------------------------------------------

if [ "$REPORT_ONLY" = 1 ]; then
  write_matrix
  echo "docs/baseline/rust-only-matrix.md written"
  exit 0
fi

restore_core
"prepare_$PLATFORM"
run_launches

judge | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))
write_matrix
note "docs/baseline/rust-only-matrix.md written"

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all observations hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
