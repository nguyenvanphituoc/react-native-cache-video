#!/usr/bin/env bash
# Builds the Rust core for the apps.
#   build.sh android  -> rust/dist/android/jniLibs/<abi>/librncv_core.so
#                        rust/dist/android/verifier.jar  (the verifier's Kotlin classes)
#   build.sh ios      -> rust/dist/ios/RncvCore.xcframework
#
# RNCV_LOCAL_ORIGINS=1 builds a check core that may fetch from 127.0.0.1, for the
# scripts that play a test origin on this machine. The core that is packed never
# has it: scripts/release/pack-check.sh refuses one that does.
set -euo pipefail
. "$(dirname "$0")/env.sh"

# Cargo arguments of this build, and the marker a core with the allowance holds.
FEATURES=()
if [ "${RNCV_LOCAL_ORIGINS:-0}" = 1 ]; then
  FEATURES=(--features local-origins)
fi

build_android() {
  android_env
  local out="$RUST_DIST/android"
  mkdir -p "$out/jniLibs"

  local pair triple abi lib aligns symbol symbols
  for pair in \
    aarch64-linux-android:arm64-v8a \
    armv7-linux-androideabi:armeabi-v7a \
    i686-linux-android:x86 \
    x86_64-linux-android:x86_64; do
    triple="${pair%%:*}"
    abi="${pair##*:}"
    cargo rustc --locked --release --lib ${FEATURES[@]+"${FEATURES[@]}"} --crate-type cdylib --target "$triple"
    mkdir -p "$out/jniLibs/$abi"
    lib="$out/jniLibs/$abi/librncv_core.so"
    cp "target/$triple/release/librncv_core.so" "$lib"

    aligns="$("$NDK_BIN/llvm-readelf" -lW "$lib" | awk '$1 == "LOAD" { print $NF }')"
    [ -n "$aligns" ] || die "$abi: no LOAD segment found"
    if grep -qv '^0x4000$' <<<"$aligns"; then
      die "$abi: a LOAD segment is not aligned to 16384: $(echo $aligns)"
    fi
    symbols="$("$NDK_BIN/llvm-nm" -D --defined-only "$lib")"
    for symbol in init start serve secret stop poll cancel; do
      grep -q " T Java_com_cachevideo_RustCore_$symbol\$" <<<"$symbols" ||
        die "$abi: JNI symbol for $symbol is not exported"
    done
    echo "$abi: $(stat -f %z "$lib") bytes"
  done

  # The Kotlin half of the certificate verifier ships inside its crate, as an
  # archive. Its classes go into the package as a plain jar: an app that
  # declares no Maven repository still resolves it.
  local manifest maven aar
  manifest="$(cargo metadata --locked --format-version 1 --filter-platform aarch64-linux-android |
    node -e 'let t="";process.stdin.on("data",c=>t+=c).on("end",()=>console.log(
      JSON.parse(t).packages.find(p=>p.name==="rustls-platform-verifier-android").manifest_path))')"
  maven="$(dirname "$manifest")/maven"
  [ -d "$maven" ] || die "verifier Maven repository not found beside $manifest"
  aar="$(find "$maven" -name 'rustls-platform-verifier-*.aar' | head -1)"
  [ -n "$aar" ] || die "no verifier archive under $maven"
  rm -rf "$out/maven" "$out/verifier.jar"
  unzip -p "$aar" classes.jar >"$out/verifier.jar"
  unzip -l "$out/verifier.jar" | grep -q 'org/rustls/platformverifier/CertificateVerifier.class' ||
    die "the verifier's classes are not in $aar"
}

build_ios() {
  need xcodebuild
  local out="$RUST_DIST/ios" sim="$RUST_DIST/ios-sim" triple
  for triple in aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios; do
    cargo rustc --locked --release --lib ${FEATURES[@]+"${FEATURES[@]}"} --crate-type staticlib --target "$triple"
  done
  rm -rf "$out" "$sim"
  mkdir -p "$out" "$sim"
  # An xcframework takes one library per platform, so join the simulator ones.
  xcrun lipo -create \
    target/aarch64-apple-ios-sim/release/librncv_core.a \
    target/x86_64-apple-ios/release/librncv_core.a \
    -output "$sim/librncv_core.a"
  xcodebuild -create-xcframework \
    -library target/aarch64-apple-ios/release/librncv_core.a -headers include \
    -library "$sim/librncv_core.a" -headers include \
    -output "$out/RncvCore.xcframework" >/dev/null
  rm -rf "$sim"

  local slice symbols
  for slice in "$out"/RncvCore.xcframework/*/; do
    # Rust's own standard library members carry bitcode that Apple's nm reports
    # and skips; the crate's code must be machine code that it can read.
    symbols="$(xcrun nm -gU "${slice}librncv_core.a" 2>/dev/null || true)"
    for symbol in start serve serve_guarded secret stop poll cancel save_totals free; do
      grep -q " T _rncv_core_$symbol\$" <<<"$symbols" ||
        die "$slice: _rncv_core_$symbol is not exported"
    done
    echo "$(basename "$slice"): $(xcrun lipo -archs "${slice}librncv_core.a")"
  done
}

need cargo
restore_core
cd "$RUST_DIR"
case "${1:-}" in
  android) build_android ;;
  ios) build_ios ;;
  *) die "usage: build.sh android|ios" ;;
esac
