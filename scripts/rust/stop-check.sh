#!/usr/bin/env bash
# The two stop rules of the Rust core, size and certificate, one check per call.
#
#   stop-check.sh size-android       at most 3 MB per processor type
#   stop-check.sh size-ios           at most 3 MB on iOS arm64
#   stop-check.sh without-core       library and both apps build without the core
#   stop-check.sh measure-self-test  the measurement fails when it should
#   stop-check.sh cert-ios           in the app on a simulator: a public HTTPS
#   stop-check.sh cert-android       stream is accepted, a self-signed one refused
#
# Builds are incremental; a first run on a machine takes much longer than later
# ones. Run one check at a time. Evidence: artifacts/acceptance/<run id>/.
#
# Exit 0: the check holds. Exit 1: it does not. Exit 2: it could not be run.
set -uo pipefail
. "$(dirname "$0")/env.sh"

CHECK="${1:-}"
case "$CHECK" in
  size-android | size-ios | without-core | measure-self-test | cert-ios | cert-android) ;;
  *) die "usage: stop-check.sh size-android|size-ios|without-core|measure-self-test|cert-ios|cert-android" ;;
esac

REPO="$RUST_REPO_ROOT"
CELL="rust-$CHECK"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
# shellcheck source=../acceptance/lib.sh
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

ORIGIN_PID=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  restore_core
}
trap cleanup EXIT
trap 'exit 1' INT TERM
restore_core

# --- size ----------------------------------------------------------------------

size() {
  bash "$REPO/scripts/rust/measure.sh" "$1" 2>&1 | tee "$EVIDENCE/size.txt"
  exit "${PIPESTATUS[0]}"
}

# --- without the core ----------------------------------------------------------

# apk_without_core <app>
apk_without_core() {
  local apk="$REPO/$1/android/app/build/outputs/apk/release/app-release.apk"
  android_app_build "$1" arm64-v8a "$EVIDENCE/$1-android.log" ||
    die build BUILD_FAILED "$1 for Android does not build without the core"
  # not `unzip | grep -q`: grep closes the pipe early, and pipefail then reports
  # unzip's failure, which reads as "the core is not there"
  local entries
  entries="$(unzip -l "$apk")" ||
    die build APK_UNREADABLE "$1: the entries of the APK cannot be listed"
  if grep -q 'librncv_core\.so' <<<"$entries"; then
    fail build CORE_PRESENT "$1: the APK built without the core holds it"
  else
    pass "build: $1 Android Release without the core"
  fi
}

# app_without_core <app>
app_without_core() {
  local product
  ios_app_build "$1" iphonesimulator without "$EVIDENCE/$1-ios.log" ||
    die build BUILD_FAILED "$1 for iOS does not build without the core"
  product="$(ios_app_product "$1" iphonesimulator without)"
  if grep -qraF 'rncv-core:' "$product"; then
    fail build CORE_PRESENT "$1: the app built without the core holds it"
  else
    pass "build: $1 iOS Release without the core"
  fi
}

without_core() {
  hide_core android
  hide_core ios
  (cd "$REPO" && run_logged "$EVIDENCE/library.log" yarn prepare) ||
    die build BUILD_FAILED "the library does not build (see library.log)"
  pass "build: library (yarn prepare)"
  apk_without_core example
  app_without_core example
  expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
  apk_without_core example-expo
  expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  app_without_core example-expo
}

# --- the measurement itself ----------------------------------------------------

# expect <name> <platform> <size dir> <pass|fail> <text the output must hold>
expect() {
  local output status=0 got=pass
  output="$(RNCV_SIZE_DIR="$3" bash "$REPO/scripts/rust/measure.sh" "$2" --stored 2>&1)" || status=$?
  printf '== %s %s (exit %s)\n%s\n' "$2" "$1" "$status" "$output" >>"$EVIDENCE/self-test.txt"
  [ "$status" = 0 ] || got=fail
  if [ "$got" != "$4" ]; then
    fail self-test WRONG_EXIT "$2, $1: expected to $4, exit $status"
  elif ! grep -qF "$5" <<<"$output"; then
    fail self-test WRONG_REASON "$2, $1: the output does not say '$5'"
  elif [ "$4" = fail ] && grep -qw within <<<"$output"; then
    fail self-test REPORTED_WITHIN "$2, $1: reports 'within' although it fails"
  else
    pass "self-test: $2, $1"
  fi
}

CORE_TEXT="rncv-core: origin certificate refused"
CORE_JNI="Java_com_cachevideo_RustCore_start"

# fake_apk <file> <what the core library holds: none|empty|code|big>
fake_apk() {
  local tree abi
  tree="$(mktemp -d)"
  echo dex >"$tree/classes.dex"
  for abi in armeabi-v7a arm64-v8a x86 x86_64; do
    mkdir -p "$tree/lib/$abi"
    echo app >"$tree/lib/$abi/libapp.so"
    case "$2" in
      none) ;;
      empty) echo nothing >"$tree/lib/$abi/librncv_core.so" ;;
      code | big) echo "$CORE_TEXT $CORE_JNI" >"$tree/lib/$abi/librncv_core.so" ;;
    esac
    [ "$2" != big ] || head -c $((4 * 1024 * 1024)) /dev/zero >>"$tree/lib/$abi/librncv_core.so"
  done
  mkdir -p "$(dirname "$1")"
  rm -f "$1"
  (cd "$tree" && zip -q -r "$1" .)
  rm -rf "$tree"
}

# fake_app <folder> <none|code|big>
fake_app() {
  rm -rf "$1"
  mkdir -p "$1"
  /usr/libexec/PlistBuddy -c 'Add :CFBundleExecutable string App' "$1/Info.plist" >/dev/null
  echo app >"$1/App"
  [ "$2" = none ] || echo "$CORE_TEXT" >>"$1/App"
  [ "$2" != big ] || head -c $((4 * 1024 * 1024)) /dev/zero >>"$1/App"
}

# size_case <name> <baseline: missing|none|code> <with core> <pass|fail> <text>
size_case() {
  local dir="$WORK/${1// /-}"
  if [ "$2" != missing ]; then
    fake_apk "$dir/android/baseline.apk" "$2"
    fake_app "$dir/ios/baseline.app" "$2"
  fi
  fake_apk "$dir/android/with-core.apk" "$3"
  # an executable without the core's code, for the cases that leave it out
  fake_app "$dir/ios/with-core.app" "${3/empty/none}"
  expect "$1" android "$dir" "$4" "$5"
  expect "$1" ios "$dir" "$4" "$5"
}

self_test() {
  WORK="$(mktemp -d)"
  size_case "core within the limit" none code pass within
  size_case "no baseline" missing code fail BASELINE_MISSING
  size_case "no core in the build" none none fail CORE_MISSING
  size_case "a library without the core's code" none empty fail CORE_MISSING
  size_case "the baseline holds the core" code code fail BASELINE_HAS_CORE
  size_case "core over the limit" none big fail OVER
  rm -rf "$WORK"
}

# --- certificate ---------------------------------------------------------------

start_origin() {
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    die origin NOT_RUN "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$EVIDENCE/origin.log" >"$EVIDENCE/origin.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$EVIDENCE/origin.log" 2>/dev/null; do
    if ! kill -0 "$ORIGIN_PID" 2>/dev/null || [ "$waited" -ge 20 ]; then
      cat "$EVIDENCE/origin.out"
      ORIGIN_PID=""
      echo "NOT RUN $CELL: the test origin did not start (are ports 8898 and 8899 free?)"
      exit 2
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
  # the self-signed origin is up, so a refusal later is about its certificate
  curl -sk --max-time 10 -o /dev/null https://127.0.0.1:8898/ts/index.m3u8 ||
    die origin NOT_RUN "the HTTPS test origin does not answer"
}

wait_for_reports() {
  local limit=$((SECONDS + 90))
  while [ "$SECONDS" -lt "$limit" ]; do
    [ "$(grep -c '"report"' "$EVIDENCE/origin.log")" -ge 2 ] && return 0
    sleep 2
  done
  return 1
}

# Reads what the app reported to the origin. Exit 0 accepted and refused as
# they should be, 1 not, 2 the public stream could not be reached.
judge_certificates() {
  node - "$EVIDENCE/origin.log" "$CELL" <<'JS' | tee -a "$EVIDENCE/result.txt"
const [log, cell] = process.argv.slice(2);
const lines = require('fs').readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
const report = (id) => lines.find((line) => line.report?.source === id)?.report;
const say = (verdict, text) => console.log(`${verdict} ${cell} ${text}`);
const good = report('public');
const bad = report('bad-certificate');
if (!good || !bad) {
  say('FAIL', 'the app did not report both answers (see origin.log)');
  process.exit(1);
}
const handshake = lines.find((line) => line.event === 'tls-error');
let code = 0;
if (bad.status === '502' && bad.reason === 'rncv-core: origin certificate refused' && handshake) {
  say('PASS', `self-signed origin refused: ${bad.status} ${bad.reason}; origin saw ${handshake.reason}`);
} else {
  say('FAIL', `self-signed origin: ${bad.status} ${bad.reason}; handshake ${handshake?.reason ?? 'not seen'}`);
  code = 1;
}
if (good.status === '200') {
  say('PASS', 'public HTTPS stream accepted: 200');
} else if (good.status === '502' && good.reason === 'rncv-core: origin unreachable') {
  say('NOT RUN', 'public HTTPS stream unreachable: nothing says its certificate was accepted');
  code = code || 2;
} else {
  say('FAIL', `public HTTPS stream: ${good.status} ${good.reason}`);
  code = 1;
}
process.exit(code);
JS
  return "${PIPESTATUS[0]}"
}

cert_ios() {
  local udid product bundle pid
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  udid="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  udid="$(RNCV_IOS_UDID="$udid" ios_device)" ||
    die device NOT_RUN "no iOS simulator could be booted"
  ios_app_build example iphonesimulator with "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the iOS Release build failed (see build.log)"
  product="$(ios_app_product example iphonesimulator with)"
  bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"

  start_origin
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" || die launch APP_NOT_ALIVE "install failed"
  pid="$(xcrun simctl launch "$udid" "$bundle" -RNCV_CERT_CHECK 1 | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  wait_for_reports || note "no two reports after 90s"
  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  xcrun simctl io "$udid" screenshot "$EVIDENCE/screen.png" >/dev/null 2>&1
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
}

cert_android() {
  local serial apk="$REPO/example/android/app/build/outputs/apk/release/app-release.apk"
  local package=com.cachevideoexample
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for Android does not build (see rust-build.log)"
  android_app_build example arm64-v8a "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the Android Release build failed (see build.log)"
  serial="$(android_device | tail -1)"
  [ -n "$serial" ] || die device NOT_RUN "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")

  start_origin
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${adb[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    die device NOT_RUN "adb reverse failed"
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell am start -W -n "$package/.MainActivity" \
    -a android.intent.action.VIEW -d rncv://cert-check >"$EVIDENCE/launch.log" 2>&1
  wait_for_reports || note "no two reports after 90s"
  if [ -n "$("${adb[@]}" shell pidof "$package" | tr -d '\r')" ]; then
    pass "alive: $package still running"
  else
    fail alive APP_NOT_ALIVE "the app has no process"
  fi
  "${adb[@]}" exec-out screencap -p >"$EVIDENCE/screen.png"
  "${adb[@]}" logcat -d -v time >"$EVIDENCE/logcat.txt"
  "${adb[@]}" shell am force-stop "$package"
  "${adb[@]}" reverse --remove tcp:8899 >/dev/null 2>&1
  "${adb[@]}" reverse --remove tcp:8898 >/dev/null 2>&1
}

# --- run -----------------------------------------------------------------------

case "$CHECK" in
  size-android) size android ;;
  size-ios) size ios ;;
  without-core) without_core ;;
  measure-self-test) self_test ;;
  cert-ios | cert-android)
    "${CHECK/-/_}"
    judge_certificates
    status=$?
    [ "$FAILURES" = 0 ] || status=1
    exit "$status"
    ;;
esac
[ "$FAILURES" = 0 ]
