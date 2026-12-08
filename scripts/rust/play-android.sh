#!/usr/bin/env bash
# Build example/ in Release with the Rust core, run it on an Android emulator
# with 16 KB memory pages and check that both samples play and seek from the
# Rust server.
#
#   bash scripts/rust/play-android.sh
#
# Exit 0 only when: the device page size is 16384, the four marks and a 206
# answer are in the server's request log, the certificate request answered ok,
# the app is alive after the observation, two screenshots differ, the library's
# own demo cached media, and a build without the sample or without the library
# rejects with RUST_START_FAILED.
# The screenshots still have to be looked at before a run is reported as passing.
# Evidence goes to artifacts/acceptance/<run id>/ (not committed).
set -uo pipefail

CELL=rust-android
REPO=$(cd "$(dirname "$0")/../.." && pwd)
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
# shellcheck source=../acceptance/lib.sh
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

# the app is observed for at least this long after launch, in seconds
OBSERVE=35
# longest wait for the last playback mark, and for the demo's first cached file
MARK_LIMIT=90
SEGMENT_LIMIT=90

DROID="$REPO/example/android"
APK="$DROID/app/build/outputs/apk/release/app-release.apk"
WORK="$DROID/app/build/rust-spike"
BUILD_TOOLS="$ANDROID_SDK/build-tools/36.0.0"
SAMPLE_ASSET=assets/rncv-spike-sample.zip

[ -d "$REPO/rust/dist/android/jniLibs" ] && [ -d "$REPO/rust/dist/android/maven" ] ||
  run_logged "$EVIDENCE/rust-build.log" bash "$REPO/scripts/rust/build.sh" android ||
  die build BUILD_FAILED "the Rust core for Android did not build (see rust-build.log)"
[ -f "$REPO/rust/.sample/sample/video.mp4" ] ||
  run_logged "$EVIDENCE/rust-sample.log" bash "$REPO/scripts/rust/sample.sh" ||
  die build BUILD_FAILED "the sample was not generated (see rust-sample.log)"

serial=$(android_device) || die device APP_NOT_ALIVE "no Android emulator could be booted"
adb=("$ADB" -s "$serial")
abi=$("${adb[@]}" shell getprop ro.product.cpu.abi | tr -d '\r')
page=$("${adb[@]}" shell getconf PAGE_SIZE | tr -d '\r')
{
  echo "serial: $serial"
  echo "avd: $("${adb[@]}" shell getprop ro.boot.qemu.avd_name | tr -d '\r')"
  echo "api: $("${adb[@]}" shell getprop ro.build.version.sdk | tr -d '\r')"
  echo "abi: $abi"
  echo "page size: $page"
} >"$EVIDENCE/device.txt"
if [ "$page" = 16384 ]; then
  pass "page size: 16384 (device.txt)"
else
  fail page-size APP_NOT_ALIVE "the device page size is '$page', not 16384"
fi

# Gradle does not watch the library sources outside the app folder, so drop the
# old JavaScript bundle to have it written again.
find "$DROID/app/build/generated" -name 'index.android.bundle' -delete 2>/dev/null
rm -f "$APK"
note "gradlew assembleRelease"
(cd "$DROID" && run_logged "$EVIDENCE/build.log" ./gradlew assembleRelease \
  -PreactNativeArchitectures="$abi" --console=plain) ||
  die build BUILD_FAILED "the Android Release build failed (see build.log)"
[ -f "$APK" ] || die build BUILD_FAILED "no app-release.apk"
unzip -l "$APK" >"$EVIDENCE/apk-files.txt"
for entry in "lib/$abi/librncv_spike.so" "$SAMPLE_ASSET" assets/index.android.bundle; do
  grep -qE " $entry\$" "$EVIDENCE/apk-files.txt" ||
    die build BUILD_FAILED "$entry is not in the APK"
done
pass "build: Release app-release.apk with JavaScript bundle, Rust core and sample"
if "$BUILD_TOOLS/zipalign" -c -P 16 -v 4 "$APK" >"$EVIDENCE/zipalign.txt" 2>&1; then
  pass "alignment: the APK holds its libraries on 16 KB boundaries (zipalign.txt)"
else
  fail alignment BUILD_FAILED "zipalign -P 16 rejects the APK (see zipalign.txt)"
fi

package=$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$DROID/app/build.gradle")
[ -n "$package" ] || die launch APP_NOT_ALIVE "no applicationId in build.gradle"
data="/data/data/$package"
requests="$data/cache/rncv-requests.log"

# root only to read the folders of a non-debuggable app
"${adb[@]}" root >/dev/null 2>&1
"${adb[@]}" wait-for-device
"${adb[@]}" shell input keyevent KEYCODE_WAKEUP
"${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
"${adb[@]}" shell settings put global sysui_demo_allowed 1
"${adb[@]}" shell am broadcast -a com.android.systemui.demo -e command clock -e hhmm 0941 >/dev/null 2>&1
"${adb[@]}" logcat -G 8M >/dev/null 2>&1

# launch <apk> — reset, install and start; sets pid and START
launch() {
  # an empty data folder, so every log line and cached file comes from this launch
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$1" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  "${adb[@]}" logcat -c
  START=$SECONDS
  # no system keys: monkey refuses to run on an emulator without hardware keys
  "${adb[@]}" shell monkey -p "$package" -c android.intent.category.LAUNCHER \
    --pct-syskeys 0 1 >/dev/null 2>&1
  sleep 3
  pid=$("${adb[@]}" shell pidof "$package" | tr -d '\r')
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "the app has no process after launch"
}

alive() { [ "$("${adb[@]}" shell pidof "$package" | tr -d '\r')" = "$pid" ]; }
shot() { "${adb[@]}" exec-out screencap -p >"$EVIDENCE/$1"; }

# device_log <name> — the app's lines in <name>, and a crash check over all lines
device_log() {
  "${adb[@]}" logcat -d -v threadtime --pid="$pid" >"$EVIDENCE/$1"
  "${adb[@]}" logcat -d -v time >"$EVIDENCE/all-$1"
  local hit
  hit=$(grep -m1 -E "Process: $package|ANR in $package|>>> $package <<<" "$EVIDENCE/all-$1")
  if [ -n "$hit" ]; then
    fail crash APP_NOT_ALIVE "crash or ANR (see all-$1)"
  else
    pass "crash: no crash or ANR in all-$1"
  fi
}

launch "$APK"
note "launched $package (pid $pid), observing"

limit=$((SECONDS + MARK_LIMIT))
while [ "$SECONDS" -lt "$limit" ]; do
  "${adb[@]}" shell cat "$requests" 2>/dev/null |
    grep -qE '^GET /__mark\?(mp4-seek-ok|error-)' && break
  sleep 1
done
note "stopped waiting for marks $((SECONDS - START))s after launch"
sleep 2
shot screen-1.png
if wait_for_segment $SEGMENT_LIMIT "${adb[@]}" shell "find $data -type f -path '*/react-native-cache-video/*'"; then
  sleep 6
else
  note "the demo cached no media within ${SEGMENT_LIMIT}s"
fi
shot screen-2.png
left=$((OBSERVE - (SECONDS - START)))
[ "$left" -le 0 ] || sleep "$left"

if alive; then
  pass "alive: pid $pid still running $((SECONDS - START))s after launch"
else
  fail alive APP_NOT_ALIVE "process $pid is gone"
fi
check_frames "$EVIDENCE/screen-1.png" "$EVIDENCE/screen-2.png"

"${adb[@]}" shell cat "$requests" 2>/dev/null | tr -d '\r' >"$EVIDENCE/rncv-requests.log"
for mark in hls-playing hls-seek-ok mp4-playing mp4-seek-ok; do
  if grep -qE "^GET /__mark\?$mark " "$EVIDENCE/rncv-requests.log"; then
    pass "mark: $mark"
  else
    fail mark PLAYBACK_FAILED "$mark is not in rncv-requests.log"
  fi
done
if grep -qE '^GET /__mark\?error-' "$EVIDENCE/rncv-requests.log"; then
  fail mark PLAYBACK_FAILED "the player reported an error"
fi
partial=$(grep -cE '^GET /sample/[^ ]+ [^ ]+ 206 [1-9]' "$EVIDENCE/rncv-requests.log")
if [ "$partial" -gt 0 ]; then
  pass "range: $partial answers with status 206 in rncv-requests.log"
else
  fail range PLAYBACK_FAILED "no 206 answer in rncv-requests.log"
fi

device_log device.log
[ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
  fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
grep -o 'RNCV_SPIKE .*' "$EVIDENCE/device.log" >"$EVIDENCE/certificate.txt"
if grep -qE 'RNCV_SPIKE port=[0-9]+ certificate=ok ' "$EVIDENCE/certificate.txt"; then
  pass "certificate: $(grep -m1 -o 'certificate=ok.*' "$EVIDENCE/certificate.txt")"
else
  fail certificate CERTIFICATE_FAILED "no ok result (see certificate.txt)"
fi

# the library's own demo, in the same run: media in the library's cache folder
"${adb[@]}" shell "find $data -type f" 2>/dev/null | tr -d '\r' >"$EVIDENCE/app-files.txt"
media=$(grep -cE '/react-native-cache-video/.*\.(ts|m4s|mp4|aac)$' "$EVIDENCE/app-files.txt")
if [ "$media" -gt 0 ]; then
  pass "cache: the existing demo cached $media media files (app-files.txt)"
else
  fail cache CACHE_FAILED "the existing demo cached no media file"
fi

# a player that loses audio focus is paused, and only the demo has one to lose
if grep -q 'dispatching onAudioFocusChange(-1)' "$EVIDENCE/device.log"; then
  fail focus CACHE_FAILED "the Rust player paused the existing demo (audio focus lost)"
else
  pass "focus: the existing demo kept audio focus (device.log)"
fi

ANDROID_JS_PATTERN=' E ReactNativeJS|JavascriptException|Unhandled JS Exception'
LOOPBACK_PATTERN='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|CleartextNotPermitted|Failed to connect to (localhost)?/127\.0\.0\.1|ECONNREFUSED|Connection refused'
for check in "javascript:$ANDROID_JS_PATTERN" "loopback:$LOOPBACK_PATTERN"; do
  if grep -qE "${check#*:}" "$EVIDENCE/device.log"; then
    fail "${check%%:*}" APP_NOT_ALIVE "$(grep -m1 -E "${check#*:}" "$EVIDENCE/device.log" | cut -c1-300)"
  else
    pass "${check%%:*}: no match in device.log"
  fi
done

# without <name> <APK entries> <reason> — the error case: the same build with a
# part taken out, aligned and signed again.
without() {
  local name="$1" entries="$2" reason="$3" out="$WORK/$1.apk"
  note "launch $name"
  mkdir -p "$WORK"
  cp "$APK" "$WORK/$name.unaligned.apk"
  zip -q -d "$WORK/$name.unaligned.apk" "$entries" &&
    "$BUILD_TOOLS/zipalign" -f -P 16 4 "$WORK/$name.unaligned.apk" "$out" &&
    "$BUILD_TOOLS/apksigner" sign --ks "$DROID/app/debug.keystore" \
      --ks-pass pass:android --key-pass pass:android "$out" ||
    { fail "$name" BUILD_FAILED "the APK $name could not be made"; return; }
  launch "$out"
  sleep 8
  shot "screen-$name.png"
  device_log "device-$name.log"
  if alive && grep -q "RNCV_SPIKE RUST_START_FAILED: $reason" "$EVIDENCE/device-$name.log"; then
    pass "$name: rejected with RUST_START_FAILED, app alive"
  else
    fail "$name" RUST_START_FAILED "no rejection logged, or the app is gone"
  fi
}
without no-sample "$SAMPLE_ASSET" 'the sample is not in the app assets'
without no-library "lib/$abi/librncv_spike.so" 'the Rust core is not in this build'

# leave the emulator with the complete app, not a cut one
"${adb[@]}" uninstall "$package" >/dev/null 2>&1
"${adb[@]}" install "$APK" >/dev/null 2>&1
"${adb[@]}" shell am broadcast -a com.android.systemui.demo -e command exit >/dev/null 2>&1

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: $FAILURES check(s) failed, evidence in ${EVIDENCE#"$REPO"/}" |
    tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
