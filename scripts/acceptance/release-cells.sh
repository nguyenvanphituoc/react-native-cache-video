#!/usr/bin/env bash
# Build one host app in Release, run it on a simulator or emulator, and check it.
#
#   bash scripts/acceptance/release-cells.sh <cli-ios|cli-android|expo-ios|expo-android>
#
#   cli-ios, expo-ios  one MPEG-TS video plays through the server
#   cli-android        the list screen: the visible row plays, the next rows are prefetched
#   expo-android       one video plays; the app is killed and opened again with no network
#
# The videos come from scripts/origin/server.mjs on this machine (it needs ports
# 8898 and 8899). The core is built as it is shipped, and the apps list 127.0.0.1
# in `origin.allowPrivateHosts`. Run one cell at a time.
#
# Exit 0 only when every channel holds: the build, the process still alive after
# the observation, two different video frames, cached media files, the requests
# the origin got, and a log with no crash, no JavaScript error and no blocked or
# refused loopback request. Exit 2: the cell was not run.
# Screenshots still have to be looked at before a cell is reported as passing.
# Evidence goes to artifacts/acceptance/<run id>/ (not committed), and the last
# picture of a cell to artifacts/acceptance/latest/<cell>.png.
set -uo pipefail

usage() {
  echo "usage: release-cells.sh <cli-ios|cli-android|expo-ios|expo-android>" >&2
  exit 2
}

[ $# -eq 1 ] || usage
CELL="$1"
# what the Android app is opened with; the iOS cells pass the same as arguments
URL='rncv://demo?source=mpegts'
case "$CELL" in
  cli-ios) APP=example PLATFORM=ios ;;
  cli-android) APP=example PLATFORM=android URL='rncv://demo?screen=local-list' ;;
  expo-ios) APP=example-expo PLATFORM=ios ;;
  expo-android) APP=example-expo PLATFORM=android ;;
  *) usage ;;
esac

REPO=$(cd "$(dirname "$0")/../.." && pwd)
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
LATEST="$REPO/artifacts/acceptance/latest/$CELL.png"
mkdir -p "$EVIDENCE" "$(dirname "$LATEST")"
rm -f "$LATEST"
# the cache folder of a Release app is read as root
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
# shellcheck source=lib.sh
. "$REPO/scripts/acceptance/lib.sh"
# shellcheck source=lib/origin.sh
. "$REPO/scripts/acceptance/lib/origin.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

not_run() {
  printf 'NOT RUN %s: %s\n' "$CELL" "$*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

ORIGIN_PID=""
SERIAL=""
# the picture that stands for the cell
SHOT="$EVIDENCE/screen-2.png"

cleanup() {
  stop_origin
  if [ -n "$SERIAL" ]; then
    "$ADB" -s "$SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
    "$ADB" -s "$SERIAL" shell cmd connectivity airplane-mode disable >/dev/null 2>&1
  fi
}
trap cleanup EXIT

# the app is observed for at least this long after launch, in seconds
OBSERVE=35
# longest wait for the first cached media segment, in seconds
SEGMENT_LIMIT=90

# wait_until <seconds since START>
wait_until() {
  local left=$(($1 - (SECONDS - START)))
  if [ "$left" -gt 0 ]; then sleep "$left"; fi
}

# take_shots <screenshot command writing a PNG to the path given as its argument>
# The command listing the app's files is read from FILES.
take_shots() {
  if wait_for_segment $SEGMENT_LIMIT "${FILES[@]}"; then
    note "first media segment cached $((SECONDS - START))s after launch"
    sleep 6
  else
    note "no media segment after ${SEGMENT_LIMIT}s"
  fi
  "$1" "$EVIDENCE/screen-1.png"
  sleep 10
  "$1" "$EVIDENCE/screen-2.png"
  wait_until $OBSERVE
}

# asked <path>: how many requests the test origin got for it
asked() {
  grep -c "\"path\":\"$1\"" "$EVIDENCE/origin.log"
}

# wait_for_request <seconds> <path>
wait_for_request() {
  local limit=$(($1 + SECONDS))
  while [ "$SECONDS" -lt "$limit" ]; do
    [ "$(asked "$2")" -gt 0 ] && return 0
    sleep 2
  done
  return 1
}

# What the origin was asked for: the video that plays, each segment once, and on
# the list screen the first three segments of the next rows and no more.
check_origin() {
  local twice path missing=""
  twice=$(grep -oE '"path":"/ts/seg[0-9]+\.ts"' "$EVIDENCE/origin.log" | sort | uniq -d | cut -d'"' -f4 | tr '\n' ' ')
  if [ "$(asked /ts/seg000.ts)" -eq 0 ]; then
    fail origin NOT_PLAYED "no segment of the video was asked of the origin"
  elif [ -n "$twice" ]; then
    fail origin REFETCHED "asked more than once: $twice"
  else
    pass "origin: each segment of the playing video was fetched once"
  fi
  [ "$CELL" = cli-android ] || return 0
  for path in /fmp4/seg000.m4s /fmp4/seg001.m4s /fmp4/seg002.m4s /byterange/media.ts; do
    [ "$(asked "$path")" -gt 0 ] || missing="$missing $path"
  done
  if [ -n "$missing" ]; then
    fail prefetch NOT_PREFETCHED "never asked of the origin:$missing"
  elif [ "$(asked /fmp4/seg003.m4s)" -gt 0 ]; then
    fail prefetch NOT_PREFETCHED "a fourth segment of a row that is not visible was fetched"
  else
    pass "prefetch: the next rows were fetched, three segments of the HLS one"
  fi
}

# Lines of a log that mean the proxy could not be reached, or JavaScript failed.
LOOPBACK_PATTERN='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|CleartextNotPermitted|Failed to connect to (localhost)?/127\.0\.0\.1|ECONNREFUSED|App Transport Security (policy|has blocked)|NSURLErrorDomain Code=-10(04|22)|Code=-1022|Connection refused'
ANDROID_JS_PATTERN=' E ReactNativeJS|JavascriptException|Unhandled JS Exception'
IOS_JS_PATTERN='Unhandled JS Exception|Unhandled promise rejection|RCTFatal|Invariant Violation|\[javascript\].*(TypeError|ReferenceError)'

# check_log <file> <pattern> <check> <CODE> <what a match means>
check_log() {
  local hits
  hits=$(grep -E "$2" "$1" | head -5)
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits" | cut -c1-300
    fail "$3" "$4" "$5 (see $(basename "$1"))"
  else
    pass "$3: no match in $(basename "$1")"
  fi
}

run_ios() {
  local iosdir="$REPO/$APP/ios" scheme udid product bundle exe pid container media

  udid=$(ios_device) || die device APP_NOT_ALIVE "no iOS simulator could be booted"
  if [ "$APP" = example-expo ]; then
    scheme=CacheVideoExpoExample
    expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  else
    scheme=CacheVideoExample
  fi
  ios_pods "$iosdir" || die build BUILD_FAILED "pod install failed"

  note "xcodebuild Release"
  run_logged "$EVIDENCE/build.log" xcodebuild \
    -workspace "$iosdir/$scheme.xcworkspace" -scheme "$scheme" \
    -configuration Release -sdk iphonesimulator \
    -destination "platform=iOS Simulator,id=$udid" \
    -derivedDataPath "$iosdir/build/acceptance" \
    ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO build ||
    die build BUILD_FAILED "the iOS Release build of $APP failed (see build.log)"
  product="$iosdir/build/acceptance/Build/Products/Release-iphonesimulator/$scheme.app"
  [ -f "$product/main.jsbundle" ] ||
    die build BUILD_FAILED "no embedded JavaScript bundle in $scheme.app"
  pass "build: Release $scheme.app with embedded JavaScript bundle"

  bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")
  exe=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")

  # reset: an empty container, so every cached file comes from this run
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl status_bar "$udid" override --time 9:41 >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" ||
    die launch APP_NOT_ALIVE "install failed"

  touch "$EVIDENCE/.launched"
  local since
  since=$(date '+%Y-%m-%d %H:%M:%S')
  START=$SECONDS
  pid=$(xcrun simctl launch "$udid" "$bundle" -RNCV_SOURCE mpegts | awk -F': ' '{print $2}')
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  note "launched $bundle (pid $pid), observing"

  container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
  FILES=(find "$container/Library" -type f)
  ios_shot() { xcrun simctl io "$udid" screenshot "$1" >/dev/null 2>&1; }
  take_shots ios_shot

  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running $((SECONDS - START))s after launch"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  check_frames "$EVIDENCE/screen-1.png" "$EVIDENCE/screen-2.png"

  (cd "$container" && find Library Documents tmp -type f 2>/dev/null) >"$EVIDENCE/app-files.txt"
  media=$(grep -cE '\.(ts|m4s|mp4|aac)$' "$EVIDENCE/app-files.txt")
  if [ "$media" -gt 0 ]; then
    pass "cache: $media media files in the app container (app-files.txt)"
  else
    fail cache LOOPBACK_BLOCKED "no media file was cached"
  fi
  check_origin

  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/device.log" 2>/dev/null
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"

  local crashes
  crashes=$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)
  if [ -n "$crashes" ]; then
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$IOS_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"

  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl status_bar "$udid" clear >/dev/null 2>&1
}

# `open_app` and `offline_relaunch` use `adb` and `package` of `run_android`.
open_app() {
  "${adb[@]}" shell "am start -W -n $package/.MainActivity -a android.intent.action.VIEW -d '$URL'" \
    >"$EVIDENCE/launch.log" 2>&1
}

# Kills the app, takes the network and the origin away, and opens it again:
# what plays now can only come from the cache.
offline_relaunch() {
  local pid now
  if ! wait_for_request 60 /ts/seg009.ts; then
    fail offline NOT_CACHED "the last segment was never fetched, so the video is not whole in the cache"
    return
  fi
  sleep 5
  "${adb[@]}" shell am force-stop "$package"
  stop_origin
  "${adb[@]}" reverse --remove tcp:8899
  "${adb[@]}" shell cmd connectivity airplane-mode enable
  "${adb[@]}" logcat -c
  open_app
  sleep 3
  pid=$("${adb[@]}" shell pidof "$package" | tr -d '\r')
  note "killed and opened again offline (pid ${pid:-none})"
  sleep 8
  SHOT="$EVIDENCE/offline-2.png"
  android_shot "$EVIDENCE/offline-1.png"
  sleep 10
  android_shot "$SHOT"
  now=$("${adb[@]}" shell pidof "$package" | tr -d '\r')
  if [ -n "$pid" ] && [ "$now" = "$pid" ]; then
    pass "offline alive: pid $pid still running"
  else
    fail offline APP_NOT_ALIVE "process was '${pid:-none}' at launch and '${now:-none}' now"
  fi
  check_frames "$EVIDENCE/offline-1.png" "$SHOT"
  "${adb[@]}" logcat -d -v threadtime ${pid:+--pid="$pid"} >"$EVIDENCE/offline.log"
  check_log "$EVIDENCE/offline.log" "$ANDROID_JS_PATTERN" offline-javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/offline.log" "$LOOPBACK_PATTERN" offline-loopback LOOPBACK_BLOCKED "blocked or refused request"
}

run_android() {
  local droid="$REPO/$APP/android" serial apk package pid now media

  if [ "$APP" = example-expo ]; then
    expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
  fi

  # Gradle does not watch the library sources outside the app folder, so drop the
  # old JavaScript bundle to have it written again.
  find "$droid/app/build/generated" -name 'index.android.bundle' -delete 2>/dev/null

  note "gradlew assembleRelease"
  (cd "$droid" && run_logged "$EVIDENCE/build.log" ./gradlew assembleRelease \
    -PreactNativeArchitectures=arm64-v8a --console=plain) ||
    die build BUILD_FAILED "the Android Release build of $APP failed (see build.log)"
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  [ -f "$apk" ] || die build BUILD_FAILED "no app-release.apk"
  pass "build: Release app-release.apk"

  package=$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")
  [ -n "$package" ] || die launch APP_NOT_ALIVE "no applicationId in build.gradle"

  serial=$(android_device) || die device APP_NOT_ALIVE "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")
  SERIAL="$serial"

  # reset: an empty data folder, so every cached file comes from this run
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  # root only to read the cache folder of a non-debuggable app
  "${adb[@]}" root >/dev/null 2>&1
  "${adb[@]}" wait-for-device
  # after `root`, which restarts adbd and drops the forwards
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null ||
    die launch APP_NOT_ALIVE "the test origin could not be forwarded to the emulator"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" shell settings put global sysui_demo_allowed 1
  "${adb[@]}" shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941 >/dev/null 2>&1
  "${adb[@]}" logcat -G 8M >/dev/null 2>&1
  "${adb[@]}" logcat -c

  START=$SECONDS
  open_app
  sleep 3
  pid=$("${adb[@]}" shell pidof "$package" | tr -d '\r')
  note "launched $package (pid ${pid:-none}), observing"

  FILES=("${adb[@]}" shell "find /data/data/$package/cache /data/data/$package/files -type f")
  android_shot() { "${adb[@]}" exec-out screencap -p >"$1"; }
  take_shots android_shot

  now=$("${adb[@]}" shell pidof "$package" | tr -d '\r')
  if [ -n "$pid" ] && [ "$now" = "$pid" ]; then
    pass "alive: pid $pid still running $((SECONDS - START))s after launch"
  else
    fail alive APP_NOT_ALIVE "process was '${pid:-none}' at launch and '${now:-none}' now"
  fi
  check_frames "$EVIDENCE/screen-1.png" "$EVIDENCE/screen-2.png"

  "${FILES[@]}" 2>/dev/null | tr -d '\r' >"$EVIDENCE/app-files.txt"
  media=$(grep -cE '\.(ts|m4s|mp4|aac)$' "$EVIDENCE/app-files.txt")
  if [ "$media" -gt 0 ]; then
    pass "cache: $media media files in the app data folder (app-files.txt)"
  else
    fail cache LOOPBACK_BLOCKED "no media file was cached"
  fi
  if [ "$CELL" = cli-android ]; then
    # the prefetch gives way to the player, so it may end after it
    wait_for_request 60 /fmp4/seg002.m4s
  fi
  check_origin

  "${adb[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  "${adb[@]}" logcat -d -v threadtime ${pid:+--pid="$pid"} >"$EVIDENCE/device.log"
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  check_log "$EVIDENCE/logcat-all.log" "Process: $package|ANR in $package|>>> $package <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/device.log" "$ANDROID_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
  if [ "$CELL" = expo-android ]; then
    offline_relaunch
  fi

  "${adb[@]}" shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null 2>&1
  "${adb[@]}" shell am force-stop "$package"
}

# first, so a busy port ends the cell before anything is built
start_origin
note "building the core for $PLATFORM"
RNCV_LOCAL_ORIGINS=0 bash "$REPO/scripts/rust/build.sh" "$PLATFORM" >"$EVIDENCE/rust-build.log" 2>&1 ||
  die build BUILD_FAILED "the core for $PLATFORM was not built (see rust-build.log)"

if [ "$PLATFORM" = ios ]; then
  run_ios
else
  run_android
fi
[ -f "$SHOT" ] && cp "$SHOT" "$LATEST"

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: $FAILURES check(s) failed, evidence in ${EVIDENCE#"$REPO"/}" |
    tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all channels hold, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
