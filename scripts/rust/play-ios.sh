#!/usr/bin/env bash
# Build example/ in Release with the Rust core, run it on an iOS simulator and
# check that both samples play and seek from the Rust server.
#
#   bash scripts/rust/play-ios.sh
#
# Exit 0 only when: the four marks and a 206 answer are in the server's request
# log, the certificate request answered ok, the app is alive after the
# observation, two screenshots differ, the library's own demo cached media, and a
# launch without the sample rejects with RUST_START_FAILED.
# The screenshots still have to be looked at before a run is reported as passing.
# Evidence goes to artifacts/acceptance/<run id>/ (not committed).
set -uo pipefail

CELL=rust-ios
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

SCHEME=CacheVideoExample
IOSDIR="$REPO/example/ios"
# A dot folder: the app bundle holds the sample's .ts media segments, which lint
# and the type checker would otherwise read as source files.
DERIVED="$IOSDIR/build/.rust-spike"
PRODUCT="$DERIVED/Build/Products/Release-iphonesimulator/$SCHEME.app"

[ -d "$REPO/rust/dist/ios/RncvSpike.xcframework" ] ||
  run_logged "$EVIDENCE/rust-build.log" bash "$REPO/scripts/rust/build.sh" ios ||
  die build BUILD_FAILED "the Rust core for iOS did not build (see rust-build.log)"
[ -f "$REPO/rust/.sample/sample/video.mp4" ] ||
  run_logged "$EVIDENCE/rust-sample.log" bash "$REPO/scripts/rust/sample.sh" ||
  die build BUILD_FAILED "the sample was not generated (see rust-sample.log)"

udid=$(ios_device) || die device APP_NOT_ALIVE "no iOS simulator could be booted"

# always: the pod decides at install time whether the core and sample are in
note "pod install"
(cd "$IOSDIR" && run_logged "$EVIDENCE/pod-install.log" pod install) ||
  die build BUILD_FAILED "pod install failed (see pod-install.log)"

note "xcodebuild Release"
# an incremental build keeps files a previous build copied into the app
rm -rf "$PRODUCT"
run_logged "$EVIDENCE/build.log" xcodebuild \
  -workspace "$IOSDIR/$SCHEME.xcworkspace" -scheme "$SCHEME" \
  -configuration Release -sdk iphonesimulator \
  -destination "platform=iOS Simulator,id=$udid" \
  -derivedDataPath "$DERIVED" \
  ONLY_ACTIVE_ARCH=YES COMPILER_INDEX_STORE_ENABLE=NO build ||
  die build BUILD_FAILED "the iOS Release build failed (see build.log)"
[ -f "$PRODUCT/main.jsbundle" ] ||
  die build BUILD_FAILED "no embedded JavaScript bundle in $SCHEME.app"
[ -f "$PRODUCT/RncvSpikeSample.bundle/sample/index.m3u8" ] ||
  die build BUILD_FAILED "the sample is not in $SCHEME.app"
pass "build: Release $SCHEME.app with embedded JavaScript bundle and sample"

bundle=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$PRODUCT/Info.plist")
exe=$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$PRODUCT/Info.plist")

# launch <app> — reset, install and start; sets pid, container, since and START
launch() {
  # an empty container, so every log line and cached file comes from this launch
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$1" || die launch APP_NOT_ALIVE "install failed"
  since=$(date '+%Y-%m-%d %H:%M:%S')
  START=$SECONDS
  pid=$(xcrun simctl launch "$udid" "$bundle" | awk -F': ' '{print $2}')
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
}

shot() { xcrun simctl io "$udid" screenshot "$EVIDENCE/$1" >/dev/null 2>&1; }

device_log() {
  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/$1" 2>/dev/null
}

xcrun simctl status_bar "$udid" override --time 9:41 >/dev/null 2>&1
touch "$EVIDENCE/.launched"
launch "$PRODUCT"
note "launched $bundle (pid $pid), observing"
requests="$container/Library/Caches/rncv-requests.log"

limit=$((SECONDS + MARK_LIMIT))
while [ "$SECONDS" -lt "$limit" ]; do
  grep -qE '^GET /__mark\?(mp4-seek-ok|error-)' "$requests" 2>/dev/null && break
  sleep 1
done
note "stopped waiting for marks $((SECONDS - START))s after launch"
sleep 2
shot screen-1.png
if wait_for_segment $SEGMENT_LIMIT find "$container/Library/Caches/react-native-cache-video" -type f; then
  sleep 6
else
  note "the demo cached no media within ${SEGMENT_LIMIT}s"
fi
shot screen-2.png
left=$((OBSERVE - (SECONDS - START)))
[ "$left" -le 0 ] || sleep "$left"

if kill -0 "$pid" 2>/dev/null; then
  pass "alive: pid $pid still running $((SECONDS - START))s after launch"
else
  fail alive APP_NOT_ALIVE "process $pid is gone"
fi
check_frames "$EVIDENCE/screen-1.png" "$EVIDENCE/screen-2.png"

# read while the app runs: the server is inside it
cp "$requests" "$EVIDENCE/rncv-requests.log" 2>/dev/null || : >"$EVIDENCE/rncv-requests.log"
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
(cd "$container" && find Library Documents tmp -type f 2>/dev/null) >"$EVIDENCE/app-files.txt"
media=$(grep -cE '^Library/Caches/react-native-cache-video/.*\.(ts|m4s|mp4|aac)$' "$EVIDENCE/app-files.txt")
if [ "$media" -gt 0 ]; then
  pass "cache: the existing demo cached $media media files (app-files.txt)"
else
  fail cache CACHE_FAILED "the existing demo cached no media file"
fi

IOS_JS_PATTERN='Unhandled JS Exception|Unhandled promise rejection|RCTFatal|Invariant Violation|\[javascript\].*(TypeError|ReferenceError)'
LOOPBACK_PATTERN='ECONNREFUSED|App Transport Security (policy|has blocked)|NSURLErrorDomain Code=-10(04|22)|Code=-1022|Connection refused'
for check in "javascript:$IOS_JS_PATTERN" "loopback:$LOOPBACK_PATTERN"; do
  if grep -qE "${check#*:}" "$EVIDENCE/device.log"; then
    fail "${check%%:*}" APP_NOT_ALIVE "$(grep -m1 -E "${check#*:}" "$EVIDENCE/device.log" | cut -c1-300)"
  else
    pass "${check%%:*}: no match in device.log"
  fi
done

# The error case: the same build with the sample taken out of the app.
note "launch without the sample"
rm -rf "$DERIVED/no-sample"
mkdir -p "$DERIVED/no-sample"
cp -R "$PRODUCT" "$DERIVED/no-sample/"
rm -rf "$DERIVED/no-sample/$SCHEME.app/RncvSpikeSample.bundle"
xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
launch "$DERIVED/no-sample/$SCHEME.app"
sleep 8
shot screen-no-sample.png
device_log device-no-sample.log
if kill -0 "$pid" 2>/dev/null &&
  grep -q 'RNCV_SPIKE RUST_START_FAILED: the sample is not in the app bundle' "$EVIDENCE/device-no-sample.log"; then
  pass "missing sample: rejected with RUST_START_FAILED, app alive"
else
  fail missing-sample RUST_START_FAILED "no rejection logged, or the app is gone"
fi

crashes=$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)
if [ -n "$crashes" ]; then
  fail crash APP_NOT_ALIVE "new crash report: $crashes"
else
  pass "crash: no new crash report"
fi

# leave the simulator with the complete app, not the one without the sample
xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
xcrun simctl install "$udid" "$PRODUCT"
xcrun simctl status_bar "$udid" clear >/dev/null 2>&1

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: $FAILURES check(s) failed, evidence in ${EVIDENCE#"$REPO"/}" |
    tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
