#!/usr/bin/env bash
# Builds the Rust core for the apps.
#   build.sh android  -> rust/dist/android/jniLibs/<abi>/librncv_spike.so
#                        rust/dist/android/maven/  (the verifier's Kotlin component)
#   build.sh ios      -> rust/dist/ios/RncvSpike.xcframework
set -euo pipefail
. "$(dirname "$0")/env.sh"

build_android() {
  android_env
  local out="$RUST_DIST/android" report="$RUST_EVIDENCE/android.txt"
  rm -rf "$out"
  mkdir -p "$out/jniLibs" "$RUST_EVIDENCE"
  : >"$report"

  local pair triple abi lib aligns size
  for pair in \
    aarch64-linux-android:arm64-v8a \
    armv7-linux-androideabi:armeabi-v7a \
    i686-linux-android:x86 \
    x86_64-linux-android:x86_64; do
    triple="${pair%%:*}"
    abi="${pair##*:}"
    cargo rustc --locked --release --lib --crate-type cdylib --target "$triple"
    mkdir -p "$out/jniLibs/$abi"
    lib="$out/jniLibs/$abi/librncv_spike.so"
    cp "target/$triple/release/librncv_spike.so" "$lib"

    aligns="$("$NDK_BIN/llvm-readelf" -lW "$lib" | awk '$1 == "LOAD" { print $NF }')"
    [ -n "$aligns" ] || die "$abi: no LOAD segment found"
    if echo "$aligns" | grep -qv '^0x4000$'; then
      die "$abi: a LOAD segment is not aligned to 16384: $(echo "$aligns" | tr '\n' ' ')"
    fi
    for symbol in init start certificate; do
      "$NDK_BIN/llvm-nm" -D --defined-only "$lib" |
        grep -q " T Java_com_cachevideo_RustSpikeNative_$symbol\$" ||
        die "$abi: JNI symbol for $symbol is not exported"
    done
    size="$(stat -f %z "$lib")"
    echo "$abi: LOAD alignment $(echo "$aligns" | tr '\n' ' ')| 3 JNI symbols | $size bytes" |
      tee -a "$report"
  done

  # The Kotlin half of the certificate verifier ships inside its crate.
  local manifest maven
  manifest="$(cargo metadata --locked --format-version 1 --filter-platform aarch64-linux-android |
    python3 -I -c 'import json,sys
print(next(p["manifest_path"] for p in json.load(sys.stdin)["packages"]
           if p["name"] == "rustls-platform-verifier-android"))')"
  maven="$(dirname "$manifest")/maven"
  [ -d "$maven" ] || die "verifier Maven repository not found beside $manifest"
  cp -R "$maven" "$out/maven"
  find "$out/maven" -name '*.aar' | sed "s|$RUST_REPO_ROOT/||" | tee -a "$report"
}

# A minimal program calling the server and the certificate request, linked with
# the device library and stripped, against an empty one. An early warning only.
ios_size_probe() {
  local lib="$1" work="$RUST_DIST/size-probe" report="$RUST_EVIDENCE/ios-size.txt"
  rm -rf "$work"
  mkdir -p "$work"
  cat >"$work/empty.c" <<'C'
int main(void) { return 0; }
C
  cat >"$work/probe.c" <<'C'
#include "rncv_spike.h"
int main(int argc, char **argv) {
  const char *root = argc > 1 ? argv[1] : ".";
  const char *url = argc > 2 ? argv[2] : "https://example.com/";
  int port = rncv_spike_start(root, root);
  char *result = rncv_spike_certificate(url);
  int bad = port < 0 || result[0] != 'o';
  rncv_spike_free(result);
  return bad;
}
C
  local clang=(xcrun --sdk iphoneos clang -arch arm64 -miphoneos-version-min="$IPHONEOS_DEPLOYMENT_TARGET" -Os)
  "${clang[@]}" "$work/empty.c" -o "$work/empty"
  "${clang[@]}" -I "$RUST_DIR/include" "$work/probe.c" "$lib" \
    -framework Security -framework CoreFoundation -Wl,-dead_strip -o "$work/probe"
  xcrun --sdk iphoneos strip "$work/empty" "$work/probe"
  local empty probe added limit=$((3 * 1024 * 1024)) verdict="within"
  empty="$(stat -f %z "$work/empty")"
  probe="$(stat -f %z "$work/probe")"
  added=$((probe - empty))
  [ "$added" -le "$limit" ] || verdict="OVER"
  echo "early size warning (arm64 device, minimal C program, not the app): empty $empty, with core $probe, added $added bytes, $verdict the 3 MB limit ($limit)" |
    tee "$report"
}

build_ios() {
  need xcodebuild
  local out="$RUST_DIST/ios" sim="$RUST_DIST/ios-sim" report="$RUST_EVIDENCE/ios.txt" triple
  rm -rf "$out" "$sim"
  mkdir -p "$out" "$sim" "$RUST_EVIDENCE"
  for triple in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
    cargo rustc --locked --release --lib --crate-type staticlib --target "$triple"
  done
  # An xcframework takes one library per platform, so join the simulator ones.
  xcrun lipo -create \
    target/aarch64-apple-ios-sim/release/librncv_spike.a \
    target/x86_64-apple-ios/release/librncv_spike.a \
    -output "$sim/librncv_spike.a"
  xcodebuild -create-xcframework \
    -library target/aarch64-apple-ios/release/librncv_spike.a -headers include \
    -library "$sim/librncv_spike.a" -headers include \
    -output "$out/RncvSpike.xcframework"
  rm -rf "$sim"

  local slice lib symbols
  : >"$report"
  for slice in "$out"/RncvSpike.xcframework/*/; do
    lib="${slice}librncv_spike.a"
    echo "$(basename "$slice"): $(xcrun lipo -archs "$lib")" | tee -a "$report"
    # Rust's own standard library members carry bitcode that Apple's nm reports
    # and skips; the crate's code must be machine code that it can read.
    symbols="$(xcrun nm -gU "$lib" 2>/dev/null || true)"
    for symbol in start certificate free; do
      grep -q " T _rncv_spike_$symbol\$" <<<"$symbols" ||
        die "$slice: _rncv_spike_$symbol is not exported"
    done
  done
  # The deployment target recorded in the objects this crate compiled.
  echo "minos of the device objects: $(xcrun otool -l target/aarch64-apple-ios/release/librncv_spike.a 2>/dev/null |
    awk '$1 == "minos" { print $2 }' | sort -u | tr '\n' ' ')" | tee -a "$report"
  ios_size_probe "$RUST_DIR/target/aarch64-apple-ios/release/librncv_spike.a"
}

need cargo
cd "$RUST_DIR"
case "${1:-}" in
  android) build_android ;;
  ios) build_ios ;;
  *) die "usage: build.sh android|ios" ;;
esac
