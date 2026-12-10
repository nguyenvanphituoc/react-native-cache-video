#!/usr/bin/env bash
# Shared settings and app builds for the Rust core scripts. Source it; do not
# run it.

RUST_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUST_DIR="$RUST_REPO_ROOT/rust"
RUST_DIST="$RUST_DIR/dist"
# Xcode build folders. A dot folder, so lint and the type checker skip it.
RUST_DERIVED="$RUST_REPO_ROOT/artifacts/.derived"

# rustup does not add itself to PATH on this machine.
export PATH="$HOME/.cargo/bin:$PATH:/opt/homebrew/bin"
export IPHONEOS_DEPLOYMENT_TARGET=15.1
export LANG="${LANG:-en_US.UTF-8}"
export LC_ALL="${LC_ALL:-en_US.UTF-8}"

die() {
  echo "error: $*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "missing tool: $1"
}

# Compiler, archiver and linker for the four Android targets (ring compiles C).
android_env() {
  local sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
  NDK_DIR="$sdk/ndk/27.1.12297006"
  NDK_BIN="$NDK_DIR/toolchains/llvm/prebuilt/darwin-x86_64/bin"
  [ -d "$NDK_BIN" ] || die "NDK 27.1.12297006 not found at $NDK_DIR"

  local pair triple clang var upper
  for pair in \
    aarch64-linux-android:aarch64-linux-android24-clang \
    armv7-linux-androideabi:armv7a-linux-androideabi24-clang \
    i686-linux-android:i686-linux-android24-clang \
    x86_64-linux-android:x86_64-linux-android24-clang; do
    triple="${pair%%:*}"
    clang="$NDK_BIN/${pair##*:}"
    var="${triple//-/_}"
    upper="$(echo "$var" | tr '[:lower:]' '[:upper:]')"
    export "CC_$var=$clang"
    export "AR_$var=$NDK_BIN/llvm-ar"
    export "CARGO_TARGET_${upper}_LINKER=$clang"
    # 16 KB memory pages: the default output is aligned to 4 KB.
    export "CARGO_TARGET_${upper}_RUSTFLAGS=-C link-arg=-Wl,-z,max-page-size=16384"
  done
  # A global RUSTFLAGS would silently replace the per-target flags above.
  unset RUSTFLAGS CARGO_ENCODED_RUSTFLAGS
}

# --- the built core, put aside to build an app without it ----------------------

# hide_core <android|ios>
hide_core() {
  [ -d "$RUST_DIST/$1" ] || return 0
  rm -rf "$RUST_DIST/.hidden-$1"
  mv "$RUST_DIST/$1" "$RUST_DIST/.hidden-$1"
}

# Puts back whatever hide_core moved, also after a run that was killed.
restore_core() {
  local platform
  for platform in android ios; do
    [ -d "$RUST_DIST/.hidden-$platform" ] || continue
    if [ -d "$RUST_DIST/$platform" ]; then
      rm -rf "$RUST_DIST/.hidden-$platform"
    else
      mv "$RUST_DIST/.hidden-$platform" "$RUST_DIST/$platform"
    fi
  done
}

# --- host apps -----------------------------------------------------------------

# android_app_build <example|example-expo> <abi list> <log>
# The APK is <app>/android/app/build/outputs/apk/release/app-release.apk.
android_app_build() {
  local droid="$RUST_REPO_ROOT/$1/android"
  # Gradle does not watch the library sources outside the app folder.
  find "$droid/app/build/generated" -name 'index.android.bundle' -delete 2>/dev/null
  rm -f "$droid/app/build/outputs/apk/release/app-release.apk"
  (cd "$droid" && ./gradlew assembleRelease --console=plain \
    -PreactNativeArchitectures="$2") >"$3" 2>&1 || {
    grep -m30 -E '^(e:|\* What went wrong|FAILURE)|error:|Could not' "$3"
    tail -20 "$3"
    return 1
  }
  [ -f "$droid/app/build/outputs/apk/release/app-release.apk" ]
}

ios_scheme() {
  if [ "$1" = example-expo ]; then echo CacheVideoExpoExample; else echo CacheVideoExample; fi
}

# ios_app_build <example|example-expo> <iphoneos|iphonesimulator> <variant> <log>
# Prints nothing; the app is ios_app_product <app> <sdk> <variant>.
ios_app_build() {
  local app="$1" sdk="$2" iosdir="$RUST_REPO_ROOT/$1/ios" scheme lock status=0
  scheme="$(ios_scheme "$app")"
  local destination="generic/platform=iOS"
  [ "$sdk" = iphoneos ] || destination="generic/platform=iOS Simulator"

  # Always: the pod decides at install time whether the core is linked. A
  # tracked lock file is put back afterwards, so a build leaves no diff.
  lock="$(mktemp)"
  cp "$iosdir/Podfile.lock" "$lock" 2>/dev/null || rm -f "$lock"
  (cd "$iosdir" && pod install) >"$4" 2>&1 || status=1
  if [ "$status" = 0 ]; then
    rm -rf "$(ios_app_product "$app" "$sdk" "$3")"
    xcodebuild -workspace "$iosdir/$scheme.xcworkspace" -scheme "$scheme" \
      -configuration Release -sdk "$sdk" -destination "$destination" \
      -derivedDataPath "$RUST_DERIVED/$app-$sdk-$3" \
      ARCHS=arm64 CODE_SIGNING_ALLOWED="$([ "$sdk" = iphoneos ] && echo NO || echo YES)" \
      COMPILER_INDEX_STORE_ENABLE=NO build >>"$4" 2>&1 || status=1
  fi
  if [ -f "$lock" ] && git -C "$RUST_REPO_ROOT" ls-files --error-unmatch "$app/ios/Podfile.lock" >/dev/null 2>&1; then
    cp "$lock" "$iosdir/Podfile.lock"
  fi
  rm -f "$lock"
  if [ "$status" != 0 ]; then
    grep -m30 -E 'error:|\[!\]|BUILD FAILED' "$4"
    tail -20 "$4"
  fi
  return "$status"
}

# ios_app_product <app> <sdk> <variant>
ios_app_product() {
  echo "$RUST_DERIVED/$1-$2-$3/Build/Products/Release-$2/$(ios_scheme "$1").app"
}
