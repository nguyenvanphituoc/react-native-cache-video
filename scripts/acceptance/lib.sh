#!/usr/bin/env bash
# Shared helpers for the acceptance scripts. Source it, do not run it.
#
# Environment overrides:
#   RNCV_IOS_UDID      simulator to use (default: a booted iPhone, else IOS_DEVICE)
#   RNCV_ANDROID_AVD   emulator image to start headless when no emulator runs
#   RNCV_CLEAN_PREBUILD=1  force a clean Expo prebuild
#
# Callers set CELL, REPO and EVIDENCE before using these functions.

export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

IOS_DEVICE="iPhone 18 Pro"
ANDROID_AVD="${RNCV_ANDROID_AVD:-Pixel_6_Pro}"
ANDROID_SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
ADB="$ANDROID_SDK/platform-tools/adb"
FAILURES=0

note() { printf '%s\n' "---- $CELL: $*"; }

pass() {
  printf 'PASS %s %s\n' "$CELL" "$*" | tee -a "$EVIDENCE/result.txt"
}

# fail <check> <CODE> <reason>
fail() {
  FAILURES=$((FAILURES + 1))
  printf 'FAIL %s %s %s: %s\n' "$CELL" "$1" "$2" "$3" |
    tee -a "$EVIDENCE/result.txt"
}

# die <check> <CODE> <reason> — a failure after which nothing else can run.
die() {
  fail "$@"
  exit 1
}

# run_logged <log file> <command...>
run_logged() {
  local logfile="$1"
  shift
  if ! "$@" >"$logfile" 2>&1; then
    tail -60 "$logfile"
    return 1
  fi
}

# The centre half of a screenshot as a bitmap, so a status bar or header can
# neither make two screens look different nor hide an empty player.
centre_of() {
  local png="$1" width height
  width=$(sips -g pixelWidth "$png" | awk '/pixelWidth/ {print $2}')
  height=$(sips -g pixelHeight "$png" | awk '/pixelHeight/ {print $2}')
  sips -s format bmp -c $((height / 2)) "$width" "$png" --out "$2" >/dev/null
}

# A blank or black player has almost no distinct pixel values.
colour_count() {
  od -An -v -tx4 "$1" | awk '{for (i = 1; i <= NF; i++) s[$i] = 1} END {print length(s)}'
}

check_frames() {
  local first="$1" second="$2" a b flat=0 shot
  if [ ! -s "$first" ] || [ ! -s "$second" ]; then
    fail screen APP_NOT_ALIVE "a screenshot is missing"
    return
  fi
  a="${first%.png}.centre.bmp"
  b="${second%.png}.centre.bmp"
  centre_of "$first" "$a"
  centre_of "$second" "$b"
  for shot in "$a" "$b"; do
    [ "$(colour_count "$shot")" -ge 200 ] || flat=1
  done
  if [ "$flat" = 1 ]; then
    fail screen LOOPBACK_BLOCKED "a screenshot shows a blank or flat player area"
  elif cmp -s "$a" "$b"; then
    fail screen LOOPBACK_BLOCKED "the two screenshots show the same frame"
  else
    pass "screen: two different non-blank frames ($(basename "$first"), $(basename "$second"))"
  fi
  rm -f "$a" "$b"
}

# wait_for_segment <seconds> <command that lists the app's files...>
# Returns as soon as a media file is cached, or after the time limit.
wait_for_segment() {
  local limit=$(($1 + SECONDS))
  shift
  while [ "$SECONDS" -lt "$limit" ]; do
    "$@" 2>/dev/null | grep -qE '\.(ts|m4s|mp4|aac)[[:space:]]*$' && return 0
    sleep 2
  done
  return 1
}

# --- iOS ----------------------------------------------------------------------

ios_device() {
  local udid="${RNCV_IOS_UDID:-}"
  if [ -z "$udid" ]; then
    udid=$(xcrun simctl list devices booted |
      grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')
  fi
  if [ -z "$udid" ]; then
    udid=$(xcrun simctl list devices available |
      grep -m1 "$IOS_DEVICE (" | grep -oE '[0-9A-F-]{36}')
  fi
  [ -n "$udid" ] || return 1
  xcrun simctl bootstatus "$udid" -b >/dev/null || return 1
  printf '%s' "$udid"
}

# The names of the files the library's pod takes: `pod install` decides which
# are compiled and whether the core is linked.
pod_sources() {
  (cd "$REPO" && find ./*.podspec ios rust/include rust/dist/ios -type f \
    -not -path 'ios/build/*' 2>/dev/null | LC_ALL=C sort | md5 -q)
}

# Install pods only when they are missing, out of step with the lock file, the
# lock file still names another version of this library, or the library has
# other files than at the last install.
ios_pods() {
  local iosdir="$1" version sources
  version=$(node -p "require('$REPO/package.json').version")
  sources=$(pod_sources)
  if ! cmp -s "$iosdir/Podfile.lock" "$iosdir/Pods/Manifest.lock" ||
    [ "$(cat "$iosdir/Pods/.rncv-sources" 2>/dev/null)" != "$sources" ] ||
    ! grep -q "react-native-cache-video ($version)" "$iosdir/Podfile.lock" ||
    ! grep -q "PODFILE CHECKSUM: $(shasum "$iosdir/Podfile" | cut -d' ' -f1)" "$iosdir/Podfile.lock"; then
    note "pod install"
    (cd "$iosdir" && run_logged "$EVIDENCE/pod-install.log" pod install) || return 1
    printf '%s\n' "$sources" >"$iosdir/Pods/.rncv-sources"
  fi
}

# --- Android ------------------------------------------------------------------

android_device() {
  local serial waited=0
  serial=$("$ADB" devices | awk '/^emulator-[0-9]+\tdevice$/ {print $1; exit}')
  if [ -z "$serial" ]; then
    note "starting the $ANDROID_AVD emulator headless" >&2
    nohup "$ANDROID_SDK/emulator/emulator" -avd "$ANDROID_AVD" \
      -no-window -no-audio -no-boot-anim -no-snapshot-save \
      >"$EVIDENCE/emulator.log" 2>&1 </dev/null &
    disown
  fi
  while [ "$waited" -lt 240 ]; do
    serial=$("$ADB" devices | awk '/^emulator-[0-9]+\tdevice$/ {print $1; exit}')
    if [ -n "$serial" ] &&
      [ "$("$ADB" -s "$serial" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
      printf '%s' "$serial"
      return 0
    fi
    sleep 3
    waited=$((waited + 3))
  done
  return 1
}

# --- Expo ---------------------------------------------------------------------

# Hash of everything that decides what `expo prebuild` generates.
expo_prebuild_inputs() {
  (cd "$REPO" && cat \
    example-expo/app.json example-expo/package.json example-expo/plugins/* \
    app.plugin.js plugin/build/index.js package.json ./*.podspec yarn.lock |
    md5 -q)
}

# A clean prebuild takes the native folder with it, including build output, so
# it runs only when its inputs changed since the folder was generated.
expo_prebuild() {
  local platform="$1" stamp inputs
  stamp="$REPO/example-expo/$platform/.rncv-prebuild-stamp"
  (cd "$REPO" && run_logged "$EVIDENCE/build-plugin.log" yarn build:plugin) ||
    return 1
  inputs=$(expo_prebuild_inputs)
  if [ "${RNCV_CLEAN_PREBUILD:-}" != "1" ] && [ -f "$stamp" ] &&
    [ "$(cat "$stamp")" = "$inputs" ]; then
    note "prebuild is current (inputs unchanged since the last clean prebuild)"
    return 0
  fi
  note "expo prebuild --clean --platform $platform"
  # the app's own CLI by path: `npx expo` can pick up a legacy global expo-cli
  (cd "$REPO/example-expo" &&
    cli="$(dirname "$(node -p "require.resolve('expo/package.json')")")/bin/cli" &&
    CI=1 run_logged "$EVIDENCE/prebuild.log" \
      node "$cli" prebuild --clean --platform "$platform" --no-install) ||
    return 1
  # prebuild may rewrite package.json, so hash again after it
  expo_prebuild_inputs >"$stamp"
}
