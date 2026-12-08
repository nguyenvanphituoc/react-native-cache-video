#!/usr/bin/env bash
# Bytes the Rust core adds to the stripped Release binaries of example/, per
# processor type, and whether its Android libraries are ready for 16 KB pages.
#
#   measure.sh --build   build both apps into the spike folder, then measure.
#                        Slow: run it by hand after a change to the code.
#   measure.sh           measure the stored builds only.
#
# Folders (override with the variable):
#   RNCV_BASELINE_DIR  artifacts/size-baseline  built before any spike code
#   RNCV_SPIKE_DIR     artifacts/size-rust      built with the Rust core
# Each holds app-release.apk (four ABIs) and ios-binary-stripped (iphoneos).
# The output is also kept in artifacts/acceptance/<run id>-rust-measure/, with
# environment.txt: what rustfmt and clippy say, and this machine's simulators.
#
# Exit 0: the table was made, also when a size or an alignment fails.
# Exit not 0: what is missing is named: the baseline (BASELINE_MISSING), a build,
# a tool, or the Rust core inside a measured binary.
set -euo pipefail
. "$(dirname "$0")/env.sh"

BASELINE="${RNCV_BASELINE_DIR:-$RUST_REPO_ROOT/artifacts/size-baseline}"
SPIKE="${RNCV_SPIKE_DIR:-$RUST_REPO_ROOT/artifacts/size-rust}"
LIMIT=$((3 * 1024 * 1024))
ABIS="arm64-v8a armeabi-v7a x86 x86_64"
SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
NDK_BIN="$SDK/ndk/27.1.12297006/toolchains/llvm/prebuilt/darwin-x86_64/bin"
ZIPALIGN="$SDK/build-tools/36.0.0/zipalign"
# Text from rust/src/server.rs and rust/src/certificate.rs that survives stripping.
CORE_STRINGS=("rncv-requests.log" "address must start with https://" "status line too long")

# The same commands that built the baseline.
build() {
  export LANG="${LANG:-en_US.UTF-8}" LC_ALL="${LC_ALL:-en_US.UTF-8}"
  [ -d "$RUST_DIST/android/jniLibs" ] || bash "$RUST_REPO_ROOT/scripts/rust/build.sh" android
  [ -d "$RUST_DIST/ios/RncvSpike.xcframework" ] || bash "$RUST_REPO_ROOT/scripts/rust/build.sh" ios
  [ -f "$RUST_SAMPLE_ROOT/sample/video.mp4" ] || bash "$RUST_REPO_ROOT/scripts/rust/sample.sh"
  mkdir -p "$SPIKE"
  rm -f "$SPIKE/app-release.apk" "$SPIKE/ios-binary" "$SPIKE/ios-binary-stripped"

  (cd "$RUST_REPO_ROOT/example/android" &&
    ./gradlew assembleRelease --console=plain \
      -PreactNativeArchitectures=armeabi-v7a,arm64-v8a,x86,x86_64) >"$SPIKE/android-build.log" 2>&1 ||
    die "the Android Release build failed (see $SPIKE/android-build.log)"
  cp "$RUST_REPO_ROOT/example/android/app/build/outputs/apk/release/app-release.apk" "$SPIKE/"

  # A dot folder: the app holds the sample's .ts segments, which lint would read.
  local ios="$RUST_REPO_ROOT/example/ios"
  local derived="$ios/build/.size-rust"
  (cd "$ios" && pod install) >"$SPIKE/pod-install.log" 2>&1 ||
    die "pod install failed (see $SPIKE/pod-install.log)"
  rm -rf "$derived/Build/Products/Release-iphoneos/CacheVideoExample.app"
  xcodebuild -workspace "$ios/CacheVideoExample.xcworkspace" -scheme CacheVideoExample \
    -configuration Release -sdk iphoneos -destination generic/platform=iOS \
    -derivedDataPath "$derived" CODE_SIGNING_ALLOWED=NO IPHONEOS_DEPLOYMENT_TARGET=15.1 \
    COMPILER_INDEX_STORE_ENABLE=NO build >"$SPIKE/ios-build.log" 2>&1 ||
    die "the iOS Release build failed (see $SPIKE/ios-build.log)"
  cp "$derived/Build/Products/Release-iphoneos/CacheVideoExample.app/CacheVideoExample" "$SPIKE/ios-binary"
  xcrun strip -o "$SPIKE/ios-binary-stripped" "$SPIKE/ios-binary"

  git -C "$RUST_REPO_ROOT" rev-parse HEAD >"$SPIKE/commit.txt"
  git -C "$RUST_REPO_ROOT" status --porcelain >"$SPIKE/working-tree.txt"
}

# lib_list <apk> — "<bytes> <path>" of every native library
lib_list() {
  unzip -l "$1" | awk '$4 ~ /^lib\/.*\.so$/ { print $1, $4 }'
}

# lib_sum <list> <abi> — bytes, or nothing when the APK has no library for it
lib_sum() {
  awk -v dir="lib/$2/" 'index($2, dir) == 1 { sum += $1; n++ } END { if (n) print sum }' "$1"
}

dex_sum() {
  unzip -l "$1" | awk '$4 ~ /^classes[0-9]*\.dex$/ { sum += $1 } END { print sum + 0 }'
}

verdict() {
  if [ "$1" -le "$LIMIT" ]; then echo within; else echo OVER; fi
}

table_row() {
  printf '%-15s %10s %10s %9s  %-7s %s\n' "$@"
}

# size_row <name> <baseline bytes> <bytes with the core> <alignment>
size_row() {
  table_row "$1" "$2" "$3" "$(($3 - $2))" "$(verdict $(($3 - $2)))" "$4"
}

# load_alignment <abi> — of the Rust library taken out of the APK into $WORK
load_alignment() {
  local aligns
  aligns="$("$NDK_BIN/llvm-readelf" -lW "$WORK/$1.so" | awk '$1 == "LOAD" { print $NF }')"
  if [ -n "$aligns" ] && ! grep -qv '^0x4000$' <<<"$aligns"; then
    echo "$(echo $aligns) (16384)"
  else
    echo "$(echo $aligns) FAIL not 16384"
  fi
}

measure() {
  local base_apk="$BASELINE/app-release.apk" apk="$SPIKE/app-release.apk"
  local base_ios="$BASELINE/ios-binary-stripped" ios="$SPIKE/ios-binary-stripped"
  [ -f "$apk" ] || [ -f "$ios" ] ||
    die "nothing built to measure in $SPIKE (run: bash scripts/rust/measure.sh --build)"

  echo "baseline: $BASELINE (commit $(cat "$BASELINE/commit.txt" 2>/dev/null || echo unknown))"
  echo "with core: $SPIKE"
  (cd / && shasum -a 256 "$base_apk" "$base_ios") | sed 's/^/sha256 /'
  local file
  for file in "$apk" "$ios"; do
    [ ! -f "$file" ] || shasum -a 256 "$file" | sed 's/^/sha256 /'
  done

  local abi before after dex="" missing="not measured"
  if [ -f "$apk" ]; then
    lib_list "$base_apk" >"$EVIDENCE/libs-baseline.txt"
    lib_list "$apk" >"$EVIDENCE/libs-with-core.txt"
    dex=$(($(dex_sum "$apk") - $(dex_sum "$base_apk")))
    for abi in $ABIS; do
      unzip -p "$apk" "lib/$abi/librncv_spike.so" >"$WORK/$abi.so" 2>/dev/null || rm -f "$WORK/$abi.so"
    done
  fi

  echo
  echo "bytes added by the Rust core to the stripped Release binaries, limit $LIMIT (3 MB)"
  table_row "processor type" baseline "with core" added "3 MB" "LOAD alignment of librncv_spike.so"
  for abi in $ABIS; do
    if [ ! -f "$apk" ]; then
      echo "$abi: $missing (no APK)"
    elif [ ! -s "$WORK/$abi.so" ]; then
      echo "$abi: $missing (the APK has no Rust library for it)"
    else
      before=$(lib_sum "$EVIDENCE/libs-baseline.txt" "$abi")
      after=$(lib_sum "$EVIDENCE/libs-with-core.txt" "$abi")
      if [ -z "$before" ]; then
        echo "$abi: $missing (the baseline APK has no library for it)"
      else
        size_row "$abi" "$before" "$after" "$(load_alignment "$abi")"
      fi
    fi
  done
  if [ -f "$ios" ]; then
    size_row "iOS arm64" "$(stat -f %z "$base_ios")" "$(stat -f %z "$ios")" "- (Android only)"
  else
    echo "iOS arm64: $missing (no iOS executable)"
  fi
  if [ ! -f "$apk" ]; then
    echo "APK alignment: $missing (no APK)"
  elif "$ZIPALIGN" -c -P 16 -v 4 "$apk" >"$EVIDENCE/zipalign.txt" 2>&1; then
    echo "APK alignment (zipalign -c -P 16): pass"
  else
    echo "APK alignment (zipalign -c -P 16): FAIL (see zipalign.txt)"
  fi

  # The certificate verifier's Kotlin part is dex, shared by all ABIs.
  if [ -n "$dex" ]; then
    echo
    echo "not in the rows above: dex growth $dex bytes, the same for every ABI"
    for abi in $ABIS; do
      grep -q " lib/$abi/librncv_spike.so\$" "$EVIDENCE/libs-with-core.txt" || continue
      before=$(lib_sum "$EVIDENCE/libs-baseline.txt" "$abi")
      after=$(lib_sum "$EVIDENCE/libs-with-core.txt" "$abi")
      [ -n "$before" ] || continue
      echo "$abi with dex: $((after - before + dex)) bytes, $(verdict $((after - before + dex))) the limit"
    done
  fi

  echo
  echo "== the Rust core and certificate code are inside the measured binaries =="
  local bad=0 lib text symbol symbols
  if [ -f "$apk" ]; then
    for abi in $ABIS; do
      lib="$WORK/$abi.so"
      [ -s "$lib" ] || continue
      symbols="$("$NDK_BIN/llvm-nm" -D --defined-only "$lib")"
      for symbol in start certificate; do
        grep -q " T Java_com_cachevideo_RustSpikeNative_$symbol\$" <<<"$symbols" ||
          { echo "$abi: FAIL no JNI symbol $symbol"; bad=1; }
      done
      for text in "${CORE_STRINGS[@]}"; do
        grep -qaF "$text" "$lib" || { echo "$abi: FAIL no text '$text'"; bad=1; }
      done
      echo "$abi: checked JNI symbols start, certificate and ${#CORE_STRINGS[@]} texts"
    done
  fi
  if [ -f "$ios" ]; then
    for text in "${CORE_STRINGS[@]}"; do
      grep -qaF "$text" "$ios" || { echo "ios-arm64: FAIL no text '$text'"; bad=1; }
      ! grep -qaF "$text" "$base_ios" || { echo "ios-arm64: FAIL the baseline also holds '$text'"; bad=1; }
    done
    echo "ios-arm64: checked ${#CORE_STRINGS[@]} texts, present with the core and absent in the baseline"
  fi
  return "$bad"
}

# A record for the report: nothing here changes the table or the exit status.
environment() (
  echo "== simulators =="
  xcrun simctl list devices available 2>&1 || true
  command -v cargo >/dev/null 2>&1 || { echo "cargo: not installed"; exit 0; }
  android_env
  cd "$RUST_DIR"
  rustc --version

  echo "== rustfmt: cargo fmt --check, files that differ =="
  if ! cargo fmt --version 2>/dev/null; then
    echo "not installed"
  elif files="$(cargo fmt --check -- -l 2>&1)"; then
    echo "pass"
  else
    echo "FAIL"
    sed "s|$RUST_REPO_ROOT/||" <<<"$files" | sort -u
  fi

  echo "== clippy: cargo clippy -D warnings =="
  if ! cargo clippy --version 2>/dev/null; then
    echo "not installed"
    exit 0
  fi
  # check <name> <cargo arguments...>
  check() {
    local name="$1"
    shift
    if cargo clippy --locked "$@" -- -D warnings >"$WORK/clippy.log" 2>&1; then
      echo "$name: pass"
    else
      echo "$name: FAIL"
      grep -m5 '^error' "$WORK/clippy.log" || true
    fi
  }
  check "this machine, library and tests" --all-targets
  for target in aarch64-linux-android armv7-linux-androideabi i686-linux-android \
    x86_64-linux-android aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
    check "$target, library only" --lib --target "$target"
  done
)

case "${1:-}" in
  "" | --build) ;;
  *) die "usage: measure.sh [--build]" ;;
esac
for file in "$BASELINE/app-release.apk" "$BASELINE/ios-binary-stripped"; do
  [ -f "$file" ] || die "BASELINE_MISSING: no $file"
done
need unzip
[ -x "$NDK_BIN/llvm-readelf" ] || die "NDK 27.1.12297006 not found"
[ -x "$ZIPALIGN" ] || die "zipalign not found at $ZIPALIGN"
[ "${1:-}" != --build ] || build

EVIDENCE="$RUST_REPO_ROOT/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-rust-measure"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$EVIDENCE"
status=0
measure >"$EVIDENCE/measure.txt" || status=$?
environment >"$EVIDENCE/environment.txt"
cat "$EVIDENCE/measure.txt"
echo "evidence in ${EVIDENCE#"$RUST_REPO_ROOT"/}"
exit "$status"
