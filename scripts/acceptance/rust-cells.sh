#!/usr/bin/env bash
# One host app in Release with the Rust core, on a simulator or emulator: it
# plays and seeks the local test videos through the core, one cell per call.
#
#   rust-cells.sh cli-ios|expo-ios|cli-android|expo-android
#   rust-cells.sh self-test   the judgement fails when it should; no device
#
# The app drives itself (see `releaseRun` in its App.tsx) and reports to the
# test origin. A cell passes only when the origin log, the core's own log lines
# and those reports agree, the app stays alive, the video moves and the log has
# no crash, JavaScript error or blocked loopback request. SEEN and NOT SEEN
# lines are observations beside play and seek; they do not decide the cell.
#
# RNCV_RUN_CORE=0 runs a cell with the option off. It must end in FAIL.
#
# The test origin is on 127.0.0.1, which the shipped core refuses, so the cell
# builds a check core with the loopback allowance (RNCV_LOCAL_ORIGINS=1). The
# Android Release build has minification on: the shrinker must leave the core
# working (example/ through its own build file, example-expo/ through the
# Gradle property set below).
#
# Run one cell at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: the cell holds. Exit 1: it does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

NAME="${1:-}"
case "$NAME" in
  cli-ios) APP=example PLATFORM=ios ;;
  expo-ios) APP=example-expo PLATFORM=ios ;;
  cli-android) APP=example PLATFORM=android ;;
  expo-android) APP=example-expo PLATFORM=android ;;
  self-test) ;;
  *) die "usage: rust-cells.sh cli-ios|expo-ios|cli-android|expo-android|self-test" ;;
esac

CELL="rust-$NAME"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
ACCEPTANCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ACCEPTANCE_DIR/lib/origin.sh"
. "$ACCEPTANCE_DIR/lib/cells-judge.sh"
. "$ACCEPTANCE_DIR/lib/cells-fabricate.sh"
. "$ACCEPTANCE_DIR/lib/cells-run.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

CORE="${RNCV_RUN_CORE:-1}"
# longest wait for the app to finish its run, in seconds
RUN_LIMIT=270
# the sources whose screen is checked
SHOWN="master mpegts fmp4 byterange"

ORIGIN_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  if [ -n "$ADB_SERIAL" ]; then
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8898 >/dev/null 2>&1
  fi
  restore_core
}
trap cleanup EXIT
trap 'exit 1' INT TERM

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

# --- the judgement --------------------------------------------------------------

# --- self-test ------------------------------------------------------------------

if [ "$NAME" = self-test ]; then
  expect "a run through the core is accepted" good pass
  expect "the JavaScript proxy served" javascript fail "requests reached JavaScript"
  expect "the JavaScript proxy served, no core log" javascript fail "no served request"
  expect "one request reached JavaScript" js-request fail "1 requests reached JavaScript"
  expect "the proxy was not reached" not-reached fail "the player was not given the proxy"
  expect "the option was off" option-off fail "the option was off"
  expect "the app did not finish" unfinished fail "did not finish"
  [ "$FAILURES" = 0 ]
  exit
fi

# --- build ----------------------------------------------------------------------

# --- iOS ------------------------------------------------------------------------

# --- Android --------------------------------------------------------------------

# --- run ------------------------------------------------------------------------

restore_core
"run_$PLATFORM"

judge "$EVIDENCE" | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
