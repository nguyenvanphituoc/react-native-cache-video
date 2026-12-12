#!/usr/bin/env bash
# Bad values from JavaScript to the Rust core's native methods, in a Release
# build of example/ on a simulator or emulator.
#
#   rust-bad-values.sh android|ios
#
# The app drives itself (see example/src/components/BadValues.ts) and reports
# every call to the test origin: each argument null, of a wrong type and missing,
# and each method with no argument. It holds only when every call reported and
# ended in an error (a call without a promise: returned or threw; a method that
# takes no argument, such as `rustSecret` or `rustIndexDump`, may also answer), the core
# still served afterwards, the app is alive and there is no new crash. The
# android run also runs the core's fault tests, which cover the C entry points.
#
# Run one platform at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: it holds. Exit 1: it does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

PLATFORM="${1:-}"
case "$PLATFORM" in
  android | ios) ;;
  *)
    echo "usage: rust-bad-values.sh android|ios" >&2
    exit 2
    ;;
esac

CELL="rust-bad-values-$PLATFORM"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE" || exit 2
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

# longest wait for the app to finish its run, in seconds
RUN_LIMIT=150

ORIGIN_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  [ -z "$ADB_SERIAL" ] ||
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
  restore_core
}
trap cleanup EXIT
trap 'exit 2' INT TERM

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

start_origin() {
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    not_run "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$EVIDENCE/origin.log" >"$EVIDENCE/origin.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$EVIDENCE/origin.log" 2>/dev/null; do
    if ! kill -0 "$ORIGIN_PID" 2>/dev/null || [ "$waited" -ge 20 ]; then
      ORIGIN_PID=""
      not_run "the test origin did not start (are ports 8898 and 8899 free?)"
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
}

# wait_for_run <command that succeeds while the app is alive>
wait_for_run() {
  local limit=$((SECONDS + RUN_LIMIT))
  while [ "$SECONDS" -lt "$limit" ]; do
    grep -qE '"step":"(done|failed)"' "$EVIDENCE/origin.log" && return 0
    if ! "$@"; then
      note "the app ended during the run"
      return 0
    fi
    sleep 1
  done
  note "the app did not finish within ${RUN_LIMIT}s"
}

# What the app reported, held against every call that must have been made.
judge() {
  node - "$EVIDENCE" "$CELL" <<'JS'
const [folder, cell] = process.argv.slice(2);
const fs = require('fs');
const read = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8').split('\n');
  } catch {
    return [];
  }
};
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const origin = read('origin.log').map(parse).filter(Boolean);
const reports = origin.map((line) => line.report).filter(Boolean);
const core = read('core.log')
  .map((line) => parse(line.slice(line.indexOf('APPLOG ') + 7)))
  .filter(Boolean);

let failures = 0;
const check = (name, problem) => {
  failures += problem ? 1 : 0;
  console.log(`${problem ? 'FAIL' : 'PASS'} ${cell} ${name}${problem ? `: ${problem}` : ''}`);
};

const start = reports.find((report) => report.step === 'start');
check(
  'the core served before the calls',
  start?.state === 'ready' ? '' : `server state ${start?.state ?? 'not reported'}`
);

const methods = {
  rustStart: ['port'],
  rustServe: ['port', 'cacheFolder', 'denylist'],
  rustCancel: ['playlistFile', 'listed'],
  rustSaveTotals: ['cacheFolder', 'totals'],
  rustSecret: [],
  // the methods of the Rust core as the default engine (REQ-22)
  rustInit: [],
  rustEvictionStart: ['timeoutMs'],
  rustEvictionProtect: ['keys'],
  rustEvictionStop: [],
  rustEvictionReply: ['requestId', 'victims'],
  rustIndexDump: [],
  rustLogConfigure: ['level', 'ringSize'],
  rustPrefetchConfigure: ['window', 'concurrency', 'background'],
  rustPrefetch: ['addresses'],
  rustPrefetchAppState: ['background'],
  rustPrefetchStatus: [],
  rustKeyRules: ['rules'],
  rustExplainKey: ['address'],
};
// methods that return no promise: nothing to reject
const noPromise = ['rustSaveTotals', 'rustEvictionStop'];
for (const [method, args] of Object.entries(methods)) {
  // without a promise there is nothing to reject
  const allowed = noPromise.includes(method) ? ['returned', 'threw'] : ['rejected', 'threw'];
  const calls = [
    // a method that takes no argument is answered when called with none
    [`${method}.none`, args.length ? allowed : [...allowed, 'resolved']],
    ...args.flatMap((arg) => ['null', 'wrong-type', 'missing'].map((kind) => [`${method}.${arg}.${kind}`, allowed])),
  ];
  for (const [call, allowed] of calls) {
    const outcome = reports.find((report) => report.call === call)?.outcome;
    check(
      outcome ? `${call} ${outcome}` : call,
      !outcome ? 'no report' : allowed.includes(outcome) ? '' : `expected ${allowed.join(' or ')}`
    );
  }
}

const served = reports.find((report) => report.step === 'served');
const through =
  served?.address?.startsWith(`http://127.0.0.1:${start?.port}/`) &&
  served.address.includes('__hls_origin_url=');
check(
  'the same core server still serves after the calls',
  !served
    ? 'no report'
    : served.status !== '200'
      ? `answer ${served.status}`
      : !through
        ? `not the address of the server: ${served.address}`
        : !origin.some((line) => line.path === '/ts/index.m3u8')
          ? 'the origin was not asked'
          : !core.some(
                (line) => line.event === 'request' && line.status === 200 && line.resource === '127.0.0.1/index.m3u8'
              )
            ? 'the core logged no such request'
            : ''
);
check('the app finished its run', reports.some((report) => report.step === 'done') ? '' : 'no report');
process.exit(failures ? 1 : 0);
JS
}

# --- iOS ------------------------------------------------------------------------

run_ios() {
  local udid product bundle exe pid since crashes
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  udid="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  udid="$(RNCV_IOS_UDID="$udid" ios_device)" || not_run "no iOS simulator could be booted"
  ios_app_build example iphonesimulator with "$EVIDENCE/build.log" ||
    not_run "the iOS Release build failed (see build.log)"
  product="$(ios_app_product example iphonesimulator with)"
  bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  exe="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  [ -f "$product/main.jsbundle" ] && grep -qaF 'rncv-core:' "$product/$exe" ||
    not_run "the app has no JavaScript bundle or does not hold the core"

  start_origin
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" || not_run "install failed"
  touch "$EVIDENCE/.launched"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$udid" "$bundle" -RNCV_BAD_VALUES 1 | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || not_run "launch returned no process id"
  note "launched $bundle (pid $pid), observing"
  process_alive() { kill -0 "$pid" 2>/dev/null; }
  wait_for_run process_alive
  # a crash report is written a moment after the process ends
  sleep 8

  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/device.log" 2>/dev/null
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"

  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ] || grep -q 'Terminating app due to uncaught exception' "$EVIDENCE/device.log"; then
    grep -m3 'Terminating app' "$EVIDENCE/device.log" | cut -c1-300
    fail crash APP_NOT_ALIVE "the app crashed ${crashes:-(see device.log)}"
  else
    pass "crash: no new crash report"
  fi
}

# --- Android --------------------------------------------------------------------

run_android() {
  local droid="$REPO/example/android" apk serial package pid now
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  command -v cargo >/dev/null 2>&1 || not_run "cargo is missing"
  if cargo test --manifest-path "$REPO/rust/Cargo.toml" --test faults >"$EVIDENCE/faults.log" 2>&1; then
    pass "faults: the core's fault tests hold (faults.log)"
  else
    tail -20 "$EVIDENCE/faults.log"
    fail faults CORE_FAULTS "cargo test --test faults failed (see faults.log)"
  fi
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for Android does not build (see rust-build.log)"
  android_app_build example arm64-v8a "$EVIDENCE/build.log" ||
    not_run "the Android Release build failed (see build.log)"
  # not `grep -q`: it closes the pipe early, and pipefail then reports unzip
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    not_run "the APK does not hold the core"
  package="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"

  serial="$(android_device | tail -1)"
  [ -n "$serial" ] || not_run "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")

  start_origin
  ADB_SERIAL="$serial"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null || not_run "adb reverse failed"
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    not_run "install failed (see install.log)"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" logcat -G 8M >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $package/.MainActivity -a android.intent.action.VIEW -d 'rncv://bad-values'" \
    >"$EVIDENCE/launch.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  [ -n "$pid" ] || not_run "the app did not launch (see launch.log)"
  note "launched $package (pid $pid), observing"
  same_process() { [ "$("${adb[@]}" shell pidof "$package" | tr -d '\r')" = "$pid" ]; }
  wait_for_run same_process
  sleep 3

  now="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  if [ "$now" = "$pid" ]; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process was '$pid' at launch and '${now:-none}' now"
  fi
  "${adb[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  "${adb[@]}" logcat -d -v threadtime --pid="$pid" >"$EVIDENCE/device.log"
  "${adb[@]}" shell am force-stop "$package"
  grep -F 'APPLOG ' "$EVIDENCE/device.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"

  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  if grep -qE "Process: $package|ANR in $package|>>> $package <<<" "$EVIDENCE/logcat-all.log"; then
    grep -m1 -A6 'FATAL EXCEPTION' "$EVIDENCE/logcat-all.log" | cut -c1-300
    fail crash APP_NOT_ALIVE "crash or ANR (see logcat-all.log)"
  else
    pass "crash: no new crash"
  fi
}

# --- run ------------------------------------------------------------------------

restore_core
"run_$PLATFORM"

judge | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
