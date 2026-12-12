#!/usr/bin/env bash
# A consumer builds with the packed package and no Rust toolchain.
#
#   consumer-check.sh cli-android   the React Native CLI app, Android Release, no
#                                   Maven repository declared for the verifier
#   consumer-check.sh cli-ios | expo-android | expo-ios
#   consumer-check.sh all           pack check, then the four cells one by one
#
# Each cell: pack this checkout (`npm pack`), make a consumer app OUTSIDE the
# repository (scripts/release/consumer-app.sh), install the tarball into it as
# an ordinary dependency, build its Release app with a PATH that holds no
# `cargo`, install it, let it play one public HLS stream through the core, and
# read what happened: the core's own log lines say it served the playlist and a
# segment, two screenshots show different frames, and the log holds no crash,
# JavaScript error or blocked request to 127.0.0.1.
#
# The core in the package is the shipped one (no loopback allowance), so the
# stream is public; a machine without internet reports NOT RUN.
#
# RNCV_CONSUMER_DIR: where the apps are made (default: ~/Library/Caches/rncv-consumer,
# outside this repository). Run one cell at a time. Evidence: artifacts/acceptance/.
# Exit 0: it holds. Exit 1: it does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
NAME="${1:-}"
case "$NAME" in
  cli-android) KIND=cli PLATFORM=android ;;
  cli-ios) KIND=cli PLATFORM=ios ;;
  expo-android) KIND=expo PLATFORM=android ;;
  expo-ios) KIND=expo PLATFORM=ios ;;
  all) ;;
  *)
    echo "usage: consumer-check.sh cli-android|cli-ios|expo-android|expo-ios|all" >&2
    exit 2
    ;;
esac

if [ "$NAME" = all ]; then
  status=0
  # the shipped core of both platforms (no loopback allowance), then the package
  RNCV_LOCAL_ORIGINS=0 bash "$REPO/scripts/rust/build.sh" android >/dev/null &&
    RNCV_LOCAL_ORIGINS=0 bash "$REPO/scripts/rust/build.sh" ios >/dev/null || {
    echo "NOT RUN consumer-all: the Rust core does not build"
    exit 2
  }
  bash "$REPO/scripts/release/pack-check.sh" contents || status=1
  for cell in cli-android cli-ios expo-android expo-ios; do
    bash "$0" "$cell"
    result=$?
    echo "== $cell exit $result"
    [ "$result" = 0 ] || status=1
  done
  exit "$status"
fi

CELL="consumer-$NAME"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

# A folder without a symbolic link in its path: Xcode names a build's files by
# the linked path (`/tmp/...`) and the bundler by the real one (`/private/tmp/...`).
DIR="${RNCV_CONSUMER_DIR:-$HOME/Library/Caches/rncv-consumer}"
mkdir -p "$DIR"
DIR="$(cd "$DIR" && pwd -P)"
# the limit of the observation, in seconds
RUN_LIMIT=75

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

# --- the package and the app ----------------------------------------------------

# The shipped core, built as this machine's check builds are not: no loopback
# allowance. Done with cargo; everything after it runs without.
if [ "$PLATFORM" = android ]; then
  RNCV_LOCAL_ORIGINS=0 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for Android does not build (see rust-build.log)"
else
  RNCV_LOCAL_ORIGINS=0 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for iOS does not build (see rust-build.log)"
fi

mkdir -p "$DIR/pack"
rm -f "$DIR/pack"/*.tgz
(cd "$REPO" && npm pack --pack-destination "$DIR/pack" >"$EVIDENCE/pack.log" 2>&1) ||
  not_run "npm pack failed (see pack.log)"
TARBALL="$(ls "$DIR/pack"/*.tgz | head -1)"
bash "$REPO/scripts/release/pack-check.sh" contents >"$EVIDENCE/pack-check.log" 2>&1 ||
  fail pack PACK_CHECK "the package is not what it must be (see pack-check.log)"

# PATH without a Rust toolchain: what a consumer has
CLEAN_PATH=""
IFS=: read -ra ENTRIES <<<"$PATH"
for entry in "${ENTRIES[@]}"; do
  case "$entry" in
    *.cargo* | *rustup*) continue ;;
  esac
  [ -x "$entry/cargo" ] && continue
  CLEAN_PATH="${CLEAN_PATH:+$CLEAN_PATH:}$entry"
done
if PATH="$CLEAN_PATH" command -v cargo >/dev/null 2>&1; then
  not_run "cargo cannot be taken off the path, so the build would prove nothing"
fi
pass "no cargo on the path of the app's build"
export PATH="$CLEAN_PATH"

bash "$REPO/scripts/release/consumer-app.sh" "$KIND" "$TARBALL" "$DIR" >"$EVIDENCE/app.log" 2>&1
case $? in
  0) ;;
  2) tail -5 "$EVIDENCE/app.log"; not_run "the consumer app could not be made (see app.log)" ;;
  *) tail -20 "$EVIDENCE/app.log"; die app APP_NOT_MADE "the consumer app could not be made" ;;
esac
APP="$DIR/$KIND"
pass "app: $KIND consumer app made outside the repository ($APP)"
if grep -rq "rncv-core\|rust/dist" "$APP/android/build.gradle" "$APP/android/settings.gradle" 2>/dev/null; then
  fail app REPOSITORY_DECLARED "the app's Gradle files name the core or a Maven repository for it"
fi

# --- observing ------------------------------------------------------------------

# the app is given a few seconds to start the server and begin to play
observe() {
  local shot="$1" limit=$((SECONDS + RUN_LIMIT)) seen=""
  while [ "$SECONDS" -lt "$limit" ]; do
    sleep 3
    seen="$(grep -c '"event":"request"' "$EVIDENCE/live.log" 2>/dev/null || true)"
    [ "${seen:-0}" -ge 8 ] && break
  done
  # a while after it begins: the first seconds of a video are often a flat colour
  sleep 12
  "$shot" "$EVIDENCE/play-1.png"
  sleep 4
  "$shot" "$EVIDENCE/play-2.png"
}

# judge <core.log>
judge() {
  node - "$1" "$CELL" <<'JS'
const [file, cell] = process.argv.slice(2);
const lines = require('fs').readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('APPLOG '));
const core = lines
  .map((line) => {
    try {
      return JSON.parse(line.slice(line.indexOf('APPLOG ') + 7));
    } catch {
      return undefined;
    }
  })
  .filter(Boolean);
let failures = 0;
const check = (name, problem) => {
  failures += problem ? 1 : 0;
  console.log(`${problem ? 'FAIL' : 'PASS'} ${cell} ${name}${problem ? `: ${problem}` : ''}`);
};
const served = core.filter((line) => line.event === 'request' && line.status === 200);
check('the core started its server', core.some((line) => line.event === 'server_started') ? '' : 'no server_started line');
check('the core served a playlist', served.some((line) => /\.m3u8$/.test(line.resource)) ? '' : 'no served playlist');
check(
  'the core served a segment',
  served.some((line) => /\.(ts|m4s|mp4|aac)$/.test(line.resource)) ? '' : 'no served segment'
);
check(
  'no line of the core holds an address or a query',
  lines.some((line) => /:\/\/|\?/.test(line.slice(line.indexOf('APPLOG ')))) ? 'an address is logged' : ''
);
process.exit(failures ? 1 : 0);
JS
}

PATTERN_BLOCKED='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|App Transport Security (policy|has blocked)|Code=-1022|ECONNREFUSED'
PATTERN_JS_ANDROID=' E ReactNativeJS|JavascriptException|Unhandled JS Exception'
PATTERN_JS_IOS='Unhandled JS Exception|Unhandled promise rejection|RCTFatal|Invariant Violation'

check_log() {
  local hits
  hits="$(grep -E "$2" "$1" | head -5)"
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits" | cut -c1-300
    fail "$3" "$4" "$5 (see $(basename "$1"))"
  else
    pass "$3: no match in $(basename "$1")"
  fi
}

# --- Android --------------------------------------------------------------------

run_android() {
  local droid="$APP/android" apk serial package pid now
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  (cd "$droid" && ./gradlew assembleRelease --console=plain -PreactNativeArchitectures=arm64-v8a) \
    >"$EVIDENCE/build.log" 2>&1 || {
    grep -m30 -E '^(e:|\* What went wrong|FAILURE)|error:|Could not' "$EVIDENCE/build.log"
    die build BUILD_FAILED "the Android Release build of the consumer app failed (see build.log)"
  }
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    die build BUILD_FAILED "the APK does not hold the core"
  pass "build: consumer Release APK with the core, built with no Rust toolchain"
  package="$(sed -nE 's/^[[:space:]]*applicationId[[:space:]]+"?([^" ]+)"?.*/\1/p' "$droid/app/build.gradle" | head -1)"
  [ -n "$package" ] || package="$(aapt2 dump packagename "$apk" 2>/dev/null)"

  serial="$(android_device | tail -1)"
  [ -n "$serial" ] || not_run "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" logcat -G 8M >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" logcat -v threadtime >"$EVIDENCE/live.log" 2>&1 &
  local logcat=$!
  "${adb[@]}" shell monkey -p "$package" -c android.intent.category.LAUNCHER 1 >"$EVIDENCE/launch.log" 2>&1
  sleep 3
  pid="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  note "launched $package (pid ${pid:-none}), observing"
  android_shot() { "${adb[@]}" exec-out screencap -p >"$1"; }
  observe android_shot
  now="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  if [ -n "$pid" ] && [ "$now" = "$pid" ]; then
    pass "alive: pid $pid still running after the observation"
  else
    fail alive APP_NOT_ALIVE "process was '${pid:-none}' at launch and '${now:-none}' now"
  fi
  kill "$logcat" 2>/dev/null
  wait "$logcat" 2>/dev/null
  cp "$EVIDENCE/live.log" "$EVIDENCE/logcat-all.log"
  grep -F "($pid)" "$EVIDENCE/live.log" >"$EVIDENCE/device.log" 2>/dev/null
  "${adb[@]}" shell am force-stop "$package"
  grep -F 'APPLOG ' "$EVIDENCE/live.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"
  check_log "$EVIDENCE/logcat-all.log" "Process: $package|ANR in $package|>>> $package <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/logcat-all.log" "$PATTERN_JS_ANDROID" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/logcat-all.log" "$PATTERN_BLOCKED" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- iOS ------------------------------------------------------------------------

run_ios() {
  local ios="$APP/ios" workspace scheme udid product bundle exe pid since crashes derived
  derived="$DIR/derived/$KIND"
  # the pods are installed here, with the core of the package already in place
  (cd "$ios" && pod install) >"$EVIDENCE/pod-install.log" 2>&1 ||
    die build BUILD_FAILED "pod install failed (see pod-install.log)"
  workspace="$(ls -d "$ios"/*.xcworkspace | head -1)"
  [ -n "$workspace" ] || die build BUILD_FAILED "the app has no workspace"
  scheme="$(basename "$workspace" .xcworkspace)"
  xcodebuild -workspace "$workspace" -scheme "$scheme" -configuration Release \
    -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
    -derivedDataPath "$derived" ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO build \
    >"$EVIDENCE/build.log" 2>&1 || {
    grep -m30 -E 'error:|\[!\]|BUILD FAILED' "$EVIDENCE/build.log"
    die build BUILD_FAILED "the iOS Release build of the consumer app failed (see build.log)"
  }
  product="$derived/Build/Products/Release-iphonesimulator/$scheme.app"
  exe="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  grep -qaF 'rncv-core:' "$product/$exe" ||
    die build BUILD_FAILED "the app does not hold the core"
  pass "build: consumer Release app with the core, built with no Rust toolchain"

  # a booted iPhone, else the first one this machine has
  udid="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  udid="$(RNCV_IOS_UDID="$udid" ios_device)" || not_run "no iOS simulator could be booted"
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" || die launch APP_NOT_ALIVE "install failed"
  touch "$EVIDENCE/.launched"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$udid" "$bundle" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  note "launched $bundle (pid $pid), observing"
  # the log is read after the run: `log show` has no live form that ends
  ios_shot() { xcrun simctl io "$udid" screenshot "$1" >/dev/null 2>&1; }
  local limit=$((SECONDS + RUN_LIMIT))
  while [ "$SECONDS" -lt "$limit" ]; do
    sleep 3
    xcrun simctl spawn "$udid" log show --last 30s --style compact --info \
      --predicate "process == \"$exe\"" 2>/dev/null | grep -c '"event":"request"' | grep -qvx 0 &&
      [ "$SECONDS" -gt $((limit - RUN_LIMIT + 15)) ] && break
  done
  sleep 12
  ios_shot "$EVIDENCE/play-1.png"
  sleep 4
  ios_shot "$EVIDENCE/play-2.png"
  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running after the observation"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/device.log" 2>/dev/null
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ]; then
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$PATTERN_JS_IOS" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$PATTERN_BLOCKED" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- run ------------------------------------------------------------------------

# a machine with no internet cannot play a public stream: NOT RUN, not a failure
curl -sS -m 15 -o /dev/null -I https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8 2>/dev/null ||
  not_run "the public test stream cannot be reached from this machine"

"run_$PLATFORM"
check_frames "$EVIDENCE/play-1.png" "$EVIDENCE/play-2.png"
[ -s "$EVIDENCE/core.log" ] || fail log APP_NOT_ALIVE "the core wrote no log line"
judge "$EVIDENCE/core.log" | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
