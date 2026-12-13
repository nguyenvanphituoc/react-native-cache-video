#!/usr/bin/env bash
# rust-only: preparing the app and running the launches.
# Sourced by rust-only.sh; do not run it.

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
