#!/usr/bin/env bash
# What the published package holds: the core for every processor type, the iOS
# framework, the verifier's classes, and nothing that is only for tests.
#
#   pack-check.sh contents   pack this checkout (`npm pack`) and inspect the file
#   pack-check.sh self-test  the inspection fails when it should; no packing
#
# The core that is packed must be the shipped one. A core built for the checks,
# which may fetch from the loopback address, holds the words of
# LOCAL_MARK and is refused. Build the shipped one with
# `bash scripts/rust/build.sh android` and `... ios` (no RNCV_LOCAL_ORIGINS).
#
# The size of the download and of what it unpacks to are written to
# artifacts/release/pack-size.txt.
#
# Exit 0: the package holds what it must. Exit 1: it does not. Exit 2: it could
# not be inspected.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
# What a core built with `--features local-origins` logs; see rust/src/lib.rs.
LOCAL_MARK="rncv-local-origins-allowed"
CORE_TEXT="rncv-core: origin certificate refused"
ABIS="armeabi-v7a arm64-v8a x86 x86_64"
IOS_SLICES="ios-arm64 ios-arm64_x86_64-simulator"
VERIFIER_CLASS="org/rustls/platformverifier/CertificateVerifier.class"
# the old native servers and downloads, by file name or by what a file says
REMOVED_CODE='GCDWebServer|nanohttpd|downloadToFile|httpServerResponseReceived'
FAILURES=0
WORK=""
trap '[ -z "$WORK" ] || rm -rf "$WORK"' EXIT

fail() {
  FAILURES=$((FAILURES + 1))
  printf 'FAIL pack %s %s: %s\n' "$1" "$2" "$3"
}

pass() { printf 'PASS pack %s\n' "$1"; }

# no verdict: what cannot be inspected is never a pass
cannot() {
  echo "NOT RUN pack: $1"
  exit 2
}

# inspect_tarball <the packed file> <folder to unpack it into>
inspect_tarball() {
  mkdir -p "$2" && tar -xzf "$1" -C "$2" || cannot "the package cannot be unpacked"
  inspect "$2/package"
}

# inspect <the unpacked package folder>
inspect() {
  local root="$1" abi slice lib entries bad names texts
  [ -d "$root" ] || cannot "there is no package folder to inspect"

  names="$(cd "$root" && find . | grep -iE "$REMOVED_CODE")"
  texts="$(cd "$root" && grep -rliaE "$REMOVED_CODE" .)"
  # 1 is "no match"; more is a file that was not read
  [ $? -le 1 ] || cannot "a file of the package cannot be read"
  bad="$(printf '%s\n%s\n' "$names" "$texts" | grep . | sort -u | head -5)"
  if [ -n "$bad" ]; then
    fail removed-code REMOVED_CODE "the package still holds the old servers or downloads: $(echo $bad)"
  else
    pass "no removed server or download code"
  fi

  for abi in $ABIS; do
    lib="$root/rust/dist/android/jniLibs/$abi/librncv_core.so"
    if [ ! -s "$lib" ]; then
      fail "android-$abi" MISSING_LIBRARY "no librncv_core.so for $abi"
    elif ! grep -qaF "$CORE_TEXT" "$lib"; then
      fail "android-$abi" NOT_THE_CORE "$abi holds no code of the core"
    else
      pass "android $abi library"
    fi
  done

  lib="$root/rust/dist/android/verifier.jar"
  entries="$(unzip -l "$lib" 2>/dev/null)"
  if grep -qF "$VERIFIER_CLASS" <<<"$entries"; then
    pass "android verifier classes"
  else
    fail android-verifier MISSING_VERIFIER "verifier.jar is missing or lacks $VERIFIER_CLASS"
  fi

  if [ -s "$root/rust/dist/ios/RncvCore.xcframework/Info.plist" ]; then
    for slice in $IOS_SLICES; do
      lib="$root/rust/dist/ios/RncvCore.xcframework/$slice/librncv_core.a"
      if [ ! -s "$lib" ]; then
        fail "ios-$slice" MISSING_LIBRARY "no librncv_core.a in $slice"
      elif ! grep -qaF "$CORE_TEXT" "$lib"; then
        fail "ios-$slice" NOT_THE_CORE "$slice holds no code of the core"
      else
        pass "ios $slice library"
      fi
    done
  else
    fail ios-framework MISSING_LIBRARY "no RncvCore.xcframework"
  fi

  # the core of an app check may fetch from the loopback address
  bad="$(grep -rlaF "$LOCAL_MARK" "$root/rust/dist" 2>/dev/null)"
  if [ -n "$bad" ]; then
    fail local-origins LOCAL_ORIGINS "built with the loopback allowance: ${bad//$root\//}"
  else
    pass "no library was built with the loopback allowance"
  fi

  # LIBRARY-07: no tests, no mocks
  bad="$(cd "$root" && find . -type f \( -path '*/__tests__/*' -o -path '*/__mock__/*' \
    -o -path '*/__mocks__/*' -o -path '*/__fixtures__/*' -o -name '*.test.*' \) | head -5)"
  if [ -n "$bad" ]; then
    fail tests TEST_FILES "the package holds test files: $(echo $bad)"
  else
    pass "no test or mock file"
  fi

  for lib in app.plugin.js plugin/build/index.js react-native-cache-video.podspec \
    android/build.gradle android/consumer-rules.pro ios/CacheVideoHttpProxy.mm lib/commonjs/index.js; do
    [ -s "$root/$lib" ] || fail "file-$lib" MISSING_FILE "the package lacks $lib"
  done
}

contents() {
  local work tarball unpacked size
  mkdir -p "$REPO/artifacts/release"
  work="$(mktemp -d)"
  WORK="$work"
  # without `--ignore-scripts`: `prepare` builds lib/ and the plugin afresh
  (cd "$REPO" && npm pack --pack-destination "$work" >"$work/pack.log" 2>&1) || {
    tail -20 "$work/pack.log"
    echo "NOT RUN pack: npm pack failed"
    exit 2
  }
  tarball="$(ls "$work"/*.tgz 2>/dev/null | head -1)"
  [ -n "$tarball" ] || {
    echo "NOT RUN pack: no tarball"
    exit 2
  }
  unpacked="$work/unpacked"
  inspect_tarball "$tarball" "$unpacked"
  size="download $(stat -f %z "$tarball") bytes, unpacked $(du -sk "$unpacked/package" | cut -f1) KiB, $(basename "$tarball")"
  echo "$size" | tee "$REPO/artifacts/release/pack-size.txt"
  echo "$(tar -tzf "$tarball" | wc -l | tr -d ' ') entries" | tee -a "$REPO/artifacts/release/pack-size.txt"
}

# --- self-test -----------------------------------------------------------------

# fake <folder> — a package that holds everything it must
fake() {
  local root="$1" abi slice
  rm -rf "$root"
  for abi in $ABIS; do
    mkdir -p "$root/rust/dist/android/jniLibs/$abi"
    echo "$CORE_TEXT" >"$root/rust/dist/android/jniLibs/$abi/librncv_core.so"
  done
  mkdir -p "$root/rust/dist/android/classes/$(dirname "$VERIFIER_CLASS")"
  echo class >"$root/rust/dist/android/classes/$VERIFIER_CLASS"
  (cd "$root/rust/dist/android/classes" && zip -q -r ../verifier.jar .)
  rm -rf "$root/rust/dist/android/classes"
  mkdir -p "$root/rust/dist/ios/RncvCore.xcframework"
  echo plist >"$root/rust/dist/ios/RncvCore.xcframework/Info.plist"
  for slice in $IOS_SLICES; do
    mkdir -p "$root/rust/dist/ios/RncvCore.xcframework/$slice"
    echo "$CORE_TEXT" >"$root/rust/dist/ios/RncvCore.xcframework/$slice/librncv_core.a"
  done
  mkdir -p "$root/plugin/build" "$root/android" "$root/ios" "$root/lib/commonjs"
  for slice in app.plugin.js plugin/build/index.js react-native-cache-video.podspec \
    android/build.gradle android/consumer-rules.pro ios/CacheVideoHttpProxy.mm lib/commonjs/index.js; do
    echo x >"$root/$slice"
  done
}

# expect_not_run <name> <command that inspects>: exit 2 and no verdict
expect_not_run() {
  local name="$1" output status
  shift
  output="$("$@" 2>/dev/null)"
  status=$?
  if [ "$status" = 2 ] && grep -q '^NOT RUN' <<<"$output"; then
    pass "self-test: $name"
  else
    fail self-test WRONG_EXIT "$name: exit $status, not 2"
  fi
}

# expect <name> <pass|fail> <text a FAIL line must hold> <folder>
expect() {
  local output status=0 before=$FAILURES
  output="$(inspect "$4")" || status=2
  grep -q '^FAIL' <<<"$output" && status=1
  if [ "$status" = 2 ]; then
    fail self-test WRONG_EXIT "$1: the package could not be inspected"
  elif [ "$status" = 0 ] && [ "$2" = fail ]; then
    fail self-test WRONG_EXIT "$1: the inspection passed a package that is wrong"
  elif [ "$status" = 1 ] && [ "$2" = pass ]; then
    printf '%s\n' "$output" | grep '^FAIL'
    fail self-test WRONG_EXIT "$1: the inspection failed a good package"
  elif [ -n "$3" ] && ! grep '^FAIL' <<<"$output" | grep -qF "$3"; then
    fail self-test WRONG_REASON "$1: no FAIL line says '$3'"
  else
    pass "self-test: $1"
  fi
  [ "$FAILURES" = "$before" ]
}

self_test() {
  local work
  work="$(mktemp -d)"
  WORK="$work"
  local good="$work/good"
  fake "$good"
  expect "a complete package" pass "" "$good"

  fake "$work/a"
  rm "$work/a/rust/dist/android/jniLibs/x86/librncv_core.so"
  expect "a package missing one library" fail MISSING_LIBRARY "$work/a"

  fake "$work/b"
  echo "$LOCAL_MARK" >>"$work/b/rust/dist/android/jniLibs/arm64-v8a/librncv_core.so"
  expect "a core built with the loopback allowance" fail LOCAL_ORIGINS "$work/b"

  fake "$work/c"
  rm -r "$work/c/rust/dist/ios/RncvCore.xcframework/ios-arm64"
  expect "a framework missing a slice" fail MISSING_LIBRARY "$work/c"

  fake "$work/d"
  rm "$work/d/rust/dist/android/verifier.jar"
  expect "a package without the verifier's classes" fail MISSING_VERIFIER "$work/d"

  fake "$work/e"
  mkdir -p "$work/e/src/__mock__"
  echo x >"$work/e/src/__mock__/mock.js"
  expect "a package that holds a mock" fail TEST_FILES "$work/e"

  fake "$work/f"
  echo "empty" >"$work/f/rust/dist/ios/RncvCore.xcframework/ios-arm64/librncv_core.a"
  expect "a library without the core's code" fail NOT_THE_CORE "$work/f"

  fake "$work/g"
  mkdir -p "$work/g/ios/GCDWebServer"
  echo x >"$work/g/ios/GCDWebServer/LICENSE"
  expect "a file list that names the old iOS server" fail REMOVED_CODE "$work/g"

  local word
  for word in GCDWebServer org.nanohttpd:nanohttpd NanoHTTPD downloadToFile httpServerResponseReceived; do
    fake "$work/h"
    echo "// $word" >>"$work/h/lib/commonjs/index.js"
    expect "a file that holds $word" fail REMOVED_CODE "$work/h"
  done

  echo "not a tarball" >"$work/broken.tgz"
  expect_not_run "a package that cannot be unpacked" inspect_tarball "$work/broken.tgz" "$work/i"
  expect_not_run "a package folder that is not there" inspect "$work/absent"
  fake "$work/j"
  chmod 000 "$work/j/lib/commonjs/index.js"
  expect_not_run "a package with a file that cannot be read" inspect "$work/j"
}

case "${1:-}" in
  contents) contents ;;
  self-test) self_test ;;
  *)
    echo "usage: pack-check.sh contents|self-test" >&2
    exit 2
    ;;
esac

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL pack-check ${1}: $FAILURES problem(s)"
  exit 1
fi
echo "PASS pack-check ${1}"
