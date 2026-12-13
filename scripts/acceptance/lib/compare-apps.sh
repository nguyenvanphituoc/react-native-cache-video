#!/usr/bin/env bash
# rust-compare: waiting for a run, preparing and running the app.
# Sourced by rust-compare.sh; do not run it.

# wait_for_done <log> <command that succeeds while the app is alive>
wait_for_done() {
  local log="$1" limit=$((SECONDS + RUN_LIMIT))
  shift
  while [ "$SECONDS" -lt "$limit" ]; do
    grep -qE '"step":"(done|failed)"' "$log" && return 0
    "$@" || return 1
    sleep 1
  done
  return 1
}

prepare_android() {
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for Android does not build (see rust-build.log)"
  android_app_build example arm64-v8a "$EVIDENCE/build.log" ||
    not_run "the Android Release build failed (see build.log)"
  APK="$REPO/example/android/app/build/outputs/apk/release/app-release.apk"
  PACKAGE="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$REPO/example/android/app/build.gradle")"
  DEVICE="$(android_device | tail -1)"
  [ -n "$DEVICE" ] || not_run "no Android emulator could be booted"
  ADB_SERIAL="$DEVICE"
  "$ADB" -s "$DEVICE" install -r "$APK" >"$EVIDENCE/install.log" 2>&1 ||
    not_run "install failed (see install.log)"
  "$ADB" -s "$DEVICE" shell input keyevent KEYCODE_WAKEUP
  "$ADB" -s "$DEVICE" shell wm dismiss-keyguard >/dev/null 2>&1
  "$ADB" -s "$DEVICE" logcat -G 8M >/dev/null 2>&1
}

prepare_ios() {
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  DEVICE="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  DEVICE="$(RNCV_IOS_UDID="$DEVICE" ios_device)" || not_run "no iOS simulator could be booted"
  # Xcode does not always notice a changed JavaScript source: bundle again
  find "$RUST_DERIVED/example-iphonesimulator-with" -name 'main.jsbundle*' -delete 2>/dev/null
  ios_app_build example iphonesimulator with "$EVIDENCE/build.log" ||
    not_run "the iOS Release build failed (see build.log)"
  PRODUCT="$(ios_app_product example iphonesimulator with)"
  BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$PRODUCT/Info.plist")"
  EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$PRODUCT/Info.plist")"
}

# run_android <core 0|1> <n>: one run; leaves origin-<core>-<n>.log, mem-<core>-<n>.csv, core-<core>-<n>.log
run_android() {
  local core="$1" n="$2" tag="$1-$2" pid
  local adb=("$ADB" -s "$DEVICE")
  start_origin "$EVIDENCE/origin-$tag.log"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null || not_run "adb reverse failed"
  "${adb[@]}" shell pm clear "$PACKAGE" >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://compare?core=$core'" \
    >"$EVIDENCE/launch-$tag.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')"
  [ -n "$pid" ] || return 1
  (
    while true; do
      kb="$("${adb[@]}" shell dumpsys meminfo "$pid" 2>/dev/null | awk '/TOTAL PSS:/ {print $3; exit} /^ *TOTAL +[0-9]/ {print $2; exit}')"
      [ -z "$kb" ] || echo "$(node -p 'Date.now()'),$kb" >>"$EVIDENCE/mem-$tag.csv"
      sleep 1
    done
  ) &
  SAMPLER_PID=$!
  alive() { [ "$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')" = "$pid" ]; }
  wait_for_done "$EVIDENCE/origin-$tag.log" alive
  local status=$?
  kill "$SAMPLER_PID" 2>/dev/null
  wait "$SAMPLER_PID" 2>/dev/null
  SAMPLER_PID=""
  "${adb[@]}" logcat -d -v threadtime --pid="$pid" 2>/dev/null | grep -F 'APPLOG ' | grep -F rncv-core \
    >"$EVIDENCE/core-$tag.log"
  "${adb[@]}" shell am force-stop "$PACKAGE"
  stop_origin
  return "$status"
}

run_ios() {
  local core="$1" n="$2" tag="$1-$2" pid since
  start_origin "$EVIDENCE/origin-$tag.log"
  xcrun simctl uninstall "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$DEVICE" "$PRODUCT" || not_run "install failed"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$DEVICE" "$BUNDLE" -RNCV_COMPARE 1 -RNCV_CORE "$core" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || return 1
  (
    while true; do
      kb="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ')"
      [ -z "$kb" ] || echo "$(node -p 'Date.now()'),$kb" >>"$EVIDENCE/mem-$tag.csv"
      sleep 1
    done
  ) &
  SAMPLER_PID=$!
  alive() { kill -0 "$pid" 2>/dev/null; }
  wait_for_done "$EVIDENCE/origin-$tag.log" alive
  local status=$?
  kill "$SAMPLER_PID" 2>/dev/null
  wait "$SAMPLER_PID" 2>/dev/null
  SAMPLER_PID=""
  xcrun simctl spawn "$DEVICE" log show --start "$since" --style compact --info \
    --predicate "process == \"$EXE\"" 2>/dev/null | grep -F 'APPLOG ' >"$EVIDENCE/core-$tag.log"
  xcrun simctl terminate "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  stop_origin
  return "$status"
}
