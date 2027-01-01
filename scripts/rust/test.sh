#!/usr/bin/env bash
# Runs the tests of the Rust core.
#
#   test.sh all                   every test
#   test.sh <name> [-- args]      rust/tests/<name>.rs only, such as
#                                 dl_memory -- --ignored
#   test.sh --self-test           a test that asserts false must fail this script
#
# RNCV_RUST_CRATE names another crate to test; the self-test uses it.
# Exit 0: the tests pass. Any other code: a test fails or cannot be built.
set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/env.sh"

usage() {
  echo "usage: test.sh all | <name> [-- args] | --self-test" >&2
  exit 2
}

run_tests() {
  local name="$1"
  shift
  need cargo
  cd "${RNCV_RUST_CRATE:-$RUST_DIR}"
  if [ "$name" = all ]; then
    cargo test "$@"
  else
    cargo test --test "$name" "$@"
  fi
}

# A crate of its own with one test that holds and one that asserts false.
self_test() {
  local script="$RUST_REPO_ROOT/scripts/rust/test.sh" target
  SELF_TEST_DIR="$(mktemp -d)"
  trap 'rm -rf "$SELF_TEST_DIR"' EXIT
  local crate="$SELF_TEST_DIR" out="$SELF_TEST_DIR/out.txt"
  mkdir -p "$crate/src" "$crate/tests"
  printf '%s\n' '[package]' 'name = "rncv_self_test"' 'version = "0.0.0"' \
    'edition = "2021"' '' '[workspace]' >"$crate/Cargo.toml"
  : >"$crate/src/lib.rs"
  echo '#[test] fn holds() {}' >"$crate/tests/holds.rs"

  export RNCV_RUST_CRATE="$crate" CARGO_TARGET_DIR="$crate/target"
  # First a passing crate, so that a failure below is the assertion's.
  bash "$script" holds >"$out" 2>&1 || {
    cat "$out"
    die "self-test: a passing test failed the script"
  }

  echo '#[test] fn fails() { assert!(false, "rncv-asserts-false"); }' \
    >"$crate/tests/fails.rs"
  for target in fails all; do
    if bash "$script" "$target" >"$out" 2>&1; then
      die "self-test: '$target' exits 0 with a test that asserts false"
    fi
    grep -q rncv-asserts-false "$out" || {
      cat "$out"
      die "self-test: '$target' failed for another reason than the assertion"
    }
  done
  echo "PASS test.sh self-test"
}

case "${1:-}" in
  --self-test) self_test ;;
  '' | -*) usage ;;
  *) run_tests "$@" ;;
esac
