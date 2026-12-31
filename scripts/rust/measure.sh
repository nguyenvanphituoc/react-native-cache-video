#!/usr/bin/env bash
# Bytes the Rust core adds to the Release app of example/, per processor type,
# against the same app built without it.
#
#   measure.sh android|ios            build both apps, then measure
#   measure.sh android|ios --stored   measure the builds already stored
#
# Builds are stored in $RNCV_SIZE_DIR (default artifacts/size):
#   android/baseline.apk  android/with-core.apk   (four processor types)
#   ios/baseline.app      ios/with-core.app       (iphoneos, arm64)
#
# Android: the native libraries of the processor type plus everything that is not
# a native library (the verifier's dex, resources), uncompressed. iOS: all files
# of the app, with its executable stripped.
#
# Exit 0 only when every processor type is within 3 MB. A missing build, a
# baseline that holds the core, or a measured binary that does not hold it ends
# with its name (BASELINE_MISSING, BUILD_MISSING, BASELINE_HAS_CORE,
# CORE_MISSING) and no verdict.
set -euo pipefail
. "$(dirname "$0")/env.sh"

LIMIT=$((3 * 1024 * 1024))
ABIS="armeabi-v7a arm64-v8a x86 x86_64"
SIZE_DIR="${RNCV_SIZE_DIR:-$RUST_REPO_ROOT/artifacts/size}"
# Text of rust/src/model/origin/mod.rs and a symbol of rust/src/ffi/android/
# that survive stripping.
CORE_TEXT="rncv-core: origin certificate refused"
CORE_JNI="Java_com_cachevideo_RustCore_start"

build_android() {
  local dir="$SIZE_DIR/android" apk="$RUST_REPO_ROOT/example/android/app/build/outputs/apk/release/app-release.apk"
  mkdir -p "$dir"
  rm -f "$dir/baseline.apk" "$dir/with-core.apk"
  bash "$RUST_REPO_ROOT/scripts/rust/build.sh" android
  trap restore_core EXIT
  hide_core android
  echo "building example/ without the core"
  android_app_build example "${ABIS// /,}" "$dir/build-baseline.log" ||
    die "the Android build without the core failed (see $dir/build-baseline.log)"
  cp "$apk" "$dir/baseline.apk"
  restore_core
  echo "building example/ with the core"
  android_app_build example "${ABIS// /,}" "$dir/build-with-core.log" ||
    die "the Android build with the core failed (see $dir/build-with-core.log)"
  cp "$apk" "$dir/with-core.apk"
}

build_ios() {
  local dir="$SIZE_DIR/ios"
  mkdir -p "$dir"
  rm -rf "$dir/baseline.app" "$dir/with-core.app"
  bash "$RUST_REPO_ROOT/scripts/rust/build.sh" ios
  trap restore_core EXIT
  hide_core ios
  echo "building example/ without the core"
  ios_app_build example iphoneos without "$dir/build-baseline.log" ||
    die "the iOS build without the core failed (see $dir/build-baseline.log)"
  cp -R "$(ios_app_product example iphoneos without)" "$dir/baseline.app"
  restore_core
  echo "building example/ with the core"
  ios_app_build example iphoneos with "$dir/build-with-core.log" ||
    die "the iOS build with the core failed (see $dir/build-with-core.log)"
  cp -R "$(ios_app_product example iphoneos with)" "$dir/with-core.app"
}

verdict() {
  if [ "$1" -le "$LIMIT" ]; then echo within; else echo OVER; fi
}

row() {
  printf '%-12s %10s %10s %9s %9s %9s  %s\n' "$@"
}

# entry_sum <apk> <awk condition on the entry name $4>
entry_sum() {
  unzip -l "$1" | awk "NF == 4 && \$1 ~ /^[0-9]+\$/ && ($2) { sum += \$1 } END { print sum + 0 }"
}

has_entry() {
  unzip -l "$1" | awk -v name="$2" '$4 == name { found = 1 } END { exit !found }'
}

measure_android() {
  local base="$SIZE_DIR/android/baseline.apk" apk="$SIZE_DIR/android/with-core.apk"
  [ -f "$base" ] || die "BASELINE_MISSING: no $base"
  [ -f "$apk" ] || die "BUILD_MISSING: no $apk"

  local abi lib work
  work="$(mktemp -d)"
  for abi in $ABIS; do
    lib="lib/$abi/librncv_core.so"
    [ "$(entry_sum "$base" "index(\$4, \"lib/$abi/\") == 1")" -gt 0 ] ||
      die "BASELINE_MISSING: the baseline APK has no library for $abi"
    ! has_entry "$base" "$lib" || die "BASELINE_HAS_CORE: $lib is in the baseline APK"
    has_entry "$apk" "$lib" || die "CORE_MISSING: $lib is not in the APK with the core"
    unzip -p "$apk" "$lib" >"$work/core.so"
    grep -qaF "$CORE_TEXT" "$work/core.so" && grep -qaF "$CORE_JNI" "$work/core.so" ||
      die "CORE_MISSING: $lib does not hold the core's code"
  done
  rm -rf "$work"

  local other_before other_after other before after added status=0
  other_before="$(entry_sum "$base" '$4 !~ /^lib\//')"
  other_after="$(entry_sum "$apk" '$4 !~ /^lib\//')"
  other=$((other_after - other_before))
  echo "bytes added by the Rust core, limit $LIMIT (3 MB) per processor type"
  row "processor" "libs: base" "with core" "libs +" "other +" "added" "3 MB"
  for abi in $ABIS; do
    before="$(entry_sum "$base" "index(\$4, \"lib/$abi/\") == 1")"
    after="$(entry_sum "$apk" "index(\$4, \"lib/$abi/\") == 1")"
    added=$((after - before + other))
    row "$abi" "$before" "$after" "$((after - before))" "$other" "$added" "$(verdict "$added")"
    [ "$added" -le "$LIMIT" ] || status=1
  done
  return "$status"
}

executable_of() {
  echo "$1/$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$1/Info.plist")"
}

# app_bytes <app> — all its files, counting the executable stripped
app_bytes() {
  local exe total stripped
  exe="$(executable_of "$1")"
  total="$(find "$1" -type f -exec stat -f %z {} + | awk '{ sum += $1 } END { print sum }')"
  stripped="$(mktemp)"
  if grep -q 'Mach-O' <<<"$(file -b "$exe")"; then
    xcrun strip -o "$stripped" "$exe"
  else
    cp "$exe" "$stripped"
  fi
  echo $((total - $(stat -f %z "$exe") + $(stat -f %z "$stripped")))
  rm -f "$stripped"
}

measure_ios() {
  local base="$SIZE_DIR/ios/baseline.app" app="$SIZE_DIR/ios/with-core.app"
  [ -f "$base/Info.plist" ] && [ -f "$(executable_of "$base")" ] ||
    die "BASELINE_MISSING: no $base"
  [ -f "$app/Info.plist" ] && [ -f "$(executable_of "$app")" ] || die "BUILD_MISSING: no $app"
  ! grep -qaF "$CORE_TEXT" "$(executable_of "$base")" ||
    die "BASELINE_HAS_CORE: the baseline executable holds the core's code"
  grep -qaF "$CORE_TEXT" "$(executable_of "$app")" ||
    die "CORE_MISSING: the executable with the core does not hold its code"

  local before after added
  before="$(app_bytes "$base")"
  after="$(app_bytes "$app")"
  added=$((after - before))
  echo "bytes added by the Rust core, limit $LIMIT (3 MB) per processor type"
  row "processor" "app: base" "with core" "" "" "added" "3 MB"
  row "iOS arm64" "$before" "$after" "" "" "$added" "$(verdict "$added")"
  [ "$added" -le "$LIMIT" ]
}

platform="${1:-}"
case "$platform" in
  android | ios) ;;
  *) die "usage: measure.sh android|ios [--stored]" ;;
esac
case "${2:-}" in
  "") "build_$platform" ;;
  --stored) ;;
  *) die "usage: measure.sh android|ios [--stored]" ;;
esac
"measure_$platform"
