#!/usr/bin/env bash
# rust-cells: observing a run on iOS and on Android.
# Sourced by rust-cells.sh; do not run it.

# observe_run <screenshot command taking the PNG path>
observe_run() {
  local limit=$((SECONDS + RUN_LIMIT)) taken="" source
  while [ "$SECONDS" -lt "$limit" ]; do
    for source in $SHOWN; do
      case " $taken " in *" $source "*) continue ;; esac
      grep -q "\"step\":\"playing\",\"source\":\"$source\"" "$EVIDENCE/origin.log" || continue
      "$1" "$EVIDENCE/$source-1.png"
      sleep 2
      "$1" "$EVIDENCE/$source-2.png"
      taken="$taken $source"
    done
    grep -qE '"step":"(done|failed)"' "$EVIDENCE/origin.log" && return 0
    sleep 1
  done
  note "the app did not finish within ${RUN_LIMIT}s"
}

check_screens() {
  local source
  for source in $SHOWN; do
    check_frames "$EVIDENCE/$source-1.png" "$EVIDENCE/$source-2.png"
  done
}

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

check_cached() {
  local media
  media=$(grep -cE '\.(ts|m4s|mp4)$' "$EVIDENCE/app-files.txt")
  if [ "$media" -gt 0 ]; then
    pass "cache: $media media files in the app's folders (app-files.txt)"
  else
    fail cache NOTHING_CACHED "no media file is in the app's folders"
  fi
}

run_ios() {
  local udid product bundle exe pid since container crashes
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  udid="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  udid="$(RNCV_IOS_UDID="$udid" ios_device)" || not_run "no iOS simulator could be booted"
  if [ "$APP" = example-expo ]; then
    expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  fi
  ios_app_build "$APP" iphonesimulator with "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the iOS Release build of $APP failed (see build.log)"
  product="$(ios_app_product "$APP" iphonesimulator with)"
  bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  exe="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  [ -f "$product/main.jsbundle" ] && grep -qaF 'rncv-core:' "$product/$exe" ||
    die build BUILD_FAILED "the app has no JavaScript bundle or does not hold the core"
  pass "build: Release $exe.app with the core"

  start_origin
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" || die launch APP_NOT_ALIVE "install failed"
  touch "$EVIDENCE/.launched"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$udid" "$bundle" -RNCV_RUN 1 -RNCV_CORE "$CORE" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  note "launched $bundle (pid $pid), observing"
  ios_shot() { xcrun simctl io "$udid" screenshot "$1" >/dev/null 2>&1; }
  observe_run ios_shot

  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  container="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
  (cd "$container" && find Library Documents tmp -type f 2>/dev/null) >"$EVIDENCE/app-files.txt"
  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/device.log" 2>/dev/null
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"

  check_screens
  check_cached
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ]; then
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$IOS_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

run_android() {
  local droid="$REPO/$APP/android" apk serial package pid now properties
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for Android does not build (see rust-build.log)"
  if [ "$APP" = example-expo ]; then
    expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
  fi
  if [ "$APP" = example-expo ]; then
    # a generated project: minification is its Gradle property
    properties="$droid/gradle.properties"
    grep -q '^android.enableMinifyInReleaseBuilds=' "$properties" ||
      printf '\nandroid.enableMinifyInReleaseBuilds=true\n' >>"$properties"
    sed -i '' 's/^android.enableMinifyInReleaseBuilds=.*/android.enableMinifyInReleaseBuilds=true/' "$properties"
  fi
  rm -f "$droid/app/build/outputs/mapping/release/mapping.txt"
  android_app_build "$APP" arm64-v8a "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the Android Release build of $APP failed (see build.log)"
  # minification on: R8 writes the map of the names it changed
  [ -s "$droid/app/build/outputs/mapping/release/mapping.txt" ] ||
    die build NOT_MINIFIED "the Release build of $APP was not minified (no mapping.txt)"
  pass "build: minification is on (mapping.txt)"
  # not `grep -q`: it closes the pipe early, and pipefail then reports unzip
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    die build BUILD_FAILED "the APK does not hold the core"
  pass "build: Release app-release.apk with the core"
  package="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"

  serial="$(android_device | tail -1)"
  [ -n "$serial" ] || not_run "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")

  start_origin
  ADB_SERIAL="$serial"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${adb[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  # root only to list the cache folder of a non-debuggable app
  "${adb[@]}" root >/dev/null 2>&1
  "${adb[@]}" wait-for-device
  # restarting adbd as root drops the reversed ports
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${adb[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" logcat -G 8M >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $package/.MainActivity -a android.intent.action.VIEW -d 'rncv://run?core=$CORE'" \
    >"$EVIDENCE/launch.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  note "launched $package (pid ${pid:-none}), observing"
  android_shot() { "${adb[@]}" exec-out screencap -p >"$1"; }
  observe_run android_shot

  now="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  if [ -n "$pid" ] && [ "$now" = "$pid" ]; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process was '${pid:-none}' at launch and '${now:-none}' now"
  fi
  "${adb[@]}" shell "find /data/data/$package/cache /data/data/$package/files -type f" 2>/dev/null |
    tr -d '\r' >"$EVIDENCE/app-files.txt"
  "${adb[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  "${adb[@]}" logcat -d -v threadtime ${pid:+--pid="$pid"} >"$EVIDENCE/device.log"
  "${adb[@]}" shell am force-stop "$package"
  grep -F 'APPLOG ' "$EVIDENCE/device.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"

  check_screens
  check_cached
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  check_log "$EVIDENCE/logcat-all.log" "Process: $package|ANR in $package|>>> $package <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/device.log" "$ANDROID_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}
