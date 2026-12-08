#!/usr/bin/env bash
# Shared settings for the Rust core scripts. Source it; do not run it.

RUST_REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RUST_DIR="$RUST_REPO_ROOT/rust"
RUST_DIST="$RUST_DIR/dist"
RUST_EVIDENCE="$RUST_DIST/evidence"
RUST_SAMPLE_ROOT="$RUST_DIR/.sample"

# rustup does not add itself to PATH on this machine.
export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"
export IPHONEOS_DEPLOYMENT_TARGET=15.1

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
