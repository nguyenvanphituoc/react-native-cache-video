#!/usr/bin/env bash
# rust-index: the app and the device on each platform, and the log check.
# Sourced by rust-index.sh; do not run it.

# The device of this cell: each of these calls the one of its platform.
app_launch() { "app_launch_$PLATFORM" "$@"; }

app_pid() { "app_pid_$PLATFORM"; }

app_stop() { "app_stop_$PLATFORM"; }

app_kill9() { "app_kill9_$PLATFORM" "$@"; }

app_screenshot() { "app_screenshot_$PLATFORM" "$@"; }

app_collect() { "app_collect_$PLATFORM"; }

dev_files() { "dev_files_$PLATFORM"; }

dev_cat() { "dev_cat_$PLATFORM" "$@"; }

device_android() {
  local droid="$REPO/$APP/android" apk properties before
  BUILT_CHECK_CORE="$BUILT_CHECK_CORE android"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for Android does not build (see rust-build.log)"
  if [ "$APP" = example-expo ]; then
    expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
    properties="$droid/gradle.properties"
    grep -q '^android.enableMinifyInReleaseBuilds=' "$properties" ||
      printf '\nandroid.enableMinifyInReleaseBuilds=true\n' >>"$properties"
    sed -i '' 's/^android.enableMinifyInReleaseBuilds=.*/android.enableMinifyInReleaseBuilds=true/' "$properties"
  fi
  rm -f "$droid/app/build/outputs/mapping/release/mapping.txt"
  android_app_build "$APP" arm64-v8a "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the Android Release build of $APP failed (see build.log)"
  [ -s "$droid/app/build/outputs/mapping/release/mapping.txt" ] ||
    die build NOT_MINIFIED "the Release build of $APP was not minified (no mapping.txt)"
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    die build BUILD_FAILED "the APK does not hold the core"
  pass "build: Release app-release.apk with the check core, minified"
  PACKAGE="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"

  before="$("$ADB" devices | awk '/^emulator-[0-9]+\tdevice$/ {print $1; exit}')"
  ADB_SERIAL="$(android_device | tail -1)"
  [ -n "$ADB_SERIAL" ] || not_run "no Android emulator could be booted"
  [ -n "$before" ] || STARTED_EMULATOR=1
  ANDROID=("$ADB" -s "$ADB_SERIAL")
  "${ANDROID[@]}" uninstall "$PACKAGE" >/dev/null 2>&1
  "${ANDROID[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  # root only to list the cache folder of a non-debuggable app and to kill it
  "${ANDROID[@]}" root >/dev/null 2>&1
  "${ANDROID[@]}" wait-for-device
  "${ANDROID[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${ANDROID[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${ANDROID[@]}" shell input keyevent KEYCODE_WAKEUP
  "${ANDROID[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${ANDROID[@]}" logcat -G 8M >/dev/null 2>&1
  "${ANDROID[@]}" logcat -c
}

# app_launch <step> <core> <extractor> <policy> <limit>; prints the process id
app_launch_android() {
  "${ANDROID[@]}" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://index?step=$1&core=$2&extractor=$3&policy=$4&limit=$5'" \
    >>"$EVIDENCE/launch.log" 2>&1
  app_pid_android
}

app_pid_android() { "${ANDROID[@]}" shell pidof "$PACKAGE" | tr -d '\r'; }

app_stop_android() { "${ANDROID[@]}" shell am force-stop "$PACKAGE"; }

# a real kill of the process: not `am force-stop`, which the system does
app_kill9_android() { "${ANDROID[@]}" shell "kill -9 $1"; }

app_screenshot_android() { "${ANDROID[@]}" exec-out screencap -p >"$1"; }

dev_files_android() {
  "${ANDROID[@]}" shell "find /data/data/$PACKAGE/cache /data/data/$PACKAGE/files -type f -exec stat -c '%s %n' {} +" 2>/dev/null |
    tr -d '\r'
}

dev_cat_android() { "${ANDROID[@]}" exec-out cat "$1"; }

app_collect_android() {
  "${ANDROID[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  grep -F 'APPLOG ' "$EVIDENCE/logcat-all.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"
  check_log "$EVIDENCE/logcat-all.log" "Process: $PACKAGE|ANR in $PACKAGE|>>> $PACKAGE <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/logcat-all.log" "$ANDROID_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/logcat-all.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

device_ios() {
  local product exe booted
  BUILT_CHECK_CORE="$BUILT_CHECK_CORE ios"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for iOS does not build (see rust-build.log)"
  booted="$(xcrun simctl list devices booted | grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')"
  IOS_UDID="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  IOS_UDID="$(RNCV_IOS_UDID="$IOS_UDID" ios_device)" || not_run "no iOS simulator could be booted"
  [ "$booted" = "$IOS_UDID" ] || STARTED_SIMULATOR=1
  if [ "$APP" = example-expo ]; then
    expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  fi
  ios_app_build "$APP" iphonesimulator with "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the iOS Release build of $APP failed (see build.log)"
  product="$(ios_app_product "$APP" iphonesimulator with)"
  BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  [ -f "$product/main.jsbundle" ] && grep -qaF 'rncv-core:' "$product/$EXE" ||
    die build BUILD_FAILED "the app has no JavaScript bundle or does not hold the core"
  grep -qaF 'rncv_core_index_start' "$product/$EXE" ||
    die build BUILD_FAILED "the app's core has no index (an older static library)"
  pass "build: Release $EXE.app with the check core and its index"
  xcrun simctl uninstall "$IOS_UDID" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$IOS_UDID" "$product" || die launch APP_NOT_ALIVE "install failed"
  touch "$EVIDENCE/.launched"
  IOS_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
}

app_launch_ios() {
  xcrun simctl launch "$IOS_UDID" "$BUNDLE" -RNCV_INDEX "$1" -RNCV_CORE "$2" -RNCV_EXTRACTOR "$3" \
    -RNCV_POLICY "$4" -RNCV_LIMIT "$5" | awk -F': ' '{print $2}'
}

app_pid_ios() { xcrun simctl spawn "$IOS_UDID" launchctl list 2>/dev/null | awk -v b="UIKitApplication:$BUNDLE" 'index($3, b) == 1 && $1 ~ /^[0-9]+$/ {print $1; exit}'; }

app_stop_ios() { xcrun simctl terminate "$IOS_UDID" "$BUNDLE" >/dev/null 2>&1; }

# the simulator's processes are processes of this Mac
app_kill9_ios() { kill -9 "$1"; }

app_screenshot_ios() { xcrun simctl io "$IOS_UDID" screenshot "$1" >/dev/null 2>&1; }

dev_files_ios() {
  local container
  container="$(xcrun simctl get_app_container "$IOS_UDID" "$BUNDLE" data)"
  find "$container/Library" "$container/Documents" "$container/tmp" -type f -exec stat -f '%z %N' {} + 2>/dev/null
}

dev_cat_ios() { cat "$1"; }

app_collect_ios() {
  xcrun simctl spawn "$IOS_UDID" log show --start "$IOS_SINCE" --style compact --info \
    --predicate "process == \"$EXE\"" >"$EVIDENCE/device.log" 2>/dev/null
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"
  local crashes
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$EXE*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ]; then
    # the process this cell killed is expected to leave no report; any other is a crash
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$IOS_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

LOOPBACK_PATTERN='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|CleartextNotPermitted|Failed to connect to (localhost)?/127\.0\.0\.1|App Transport Security (policy|has blocked)|NSURLErrorDomain Code=-10(04|22)|Code=-1022'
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
