#!/usr/bin/env bash
# The cache index of the Rust core in a Release host app, on a simulator or an
# emulator: the three things the index is for, one cell per call.
#
#   rust-index.sh cli-android|expo-android|ios|self-test
#
#   cli-android   example/ on an Android emulator
#   expo-android  example-expo/ on an Android emulator
#   ios           example/ and then example-expo/ on an iOS simulator
#   self-test     the judgement fails when it should; no device
#
# Each cell runs in the index mode (`rustPlayback` on, no `urlKeyExtractor`, the
# built-in `LFUPolicy`) and observes:
#
#   (b) an upgrade  the default proxy (option off) caches videos with the
#                   JavaScript registry; the option is turned on; the same videos
#                   play with the origin cut and not one media file asked for
#                   again; the old registry file is byte for byte as it was.
#   (c) the limit   with a size limit (`LFUSizePolicy`, 8 MB) that the cached
#                   videos fit in, a new video is played from a slow origin and
#                   the JavaScript thread is blocked for 40 s (the app reports
#                   nothing in that time); the new video grows the cache past
#                   the limit, an older video is evicted, and the cached files
#                   are within the limit while the thread is blocked.
#   (a) a kill      a slow download is in flight (a `.core.part` file is on disk)
#                   when the app's process is killed with `kill -9`, not asked
#                   to stop; after the next start the index lists exactly the
#                   files on disk and no part file is left.
#
# A cell passes only when the origin's log, the app's own reports and the files
# in the app's cache folder agree. Evidence: artifacts/acceptance/<run id>/.
#
# RNCV_RUN_CORE=0 runs the cell with the option off, RNCV_EXTRACTOR=1 with a
# `urlKeyExtractor`. Each must end in FAIL.
#
# The test origin is on 127.0.0.1, which the shipped core refuses, so the cell
# builds a check core with the loopback allowance (RNCV_LOCAL_ORIGINS=1), and
# builds the shipped core again when it ends (RNCV_KEEP_CHECK_CORE=1 keeps it).
# The emulator or simulator this script starts is shut down when it ends.
#
# Run one cell at a time. Exit 0: the cell holds. Exit 1: it does not. Exit 2:
# it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

NAME="${1:-}"
case "$NAME" in
  cli-android) CELLS="example:android" ;;
  expo-android) CELLS="example-expo:android" ;;
  ios) CELLS="example:ios example-expo:ios" ;;
  self-test) CELLS="" ;;
  *) die "usage: rust-index.sh cli-android|expo-android|ios|self-test" ;;
esac

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
CELL="rust-index-$NAME"
EVIDENCE="$REPO/artifacts/acceptance/$STAMP-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
ACCEPTANCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ACCEPTANCE_DIR/lib/origin.sh"
. "$ACCEPTANCE_DIR/lib/index-judge.sh"
. "$ACCEPTANCE_DIR/lib/index-fabricate.sh"
. "$ACCEPTANCE_DIR/lib/index-run.sh"
. "$ACCEPTANCE_DIR/lib/index-devices.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

CORE="${RNCV_RUN_CORE:-1}"
EXTRACTOR="${RNCV_EXTRACTOR:-0}"
# the size limit of the limit step, in MB (the three cached videos are about
# 7 MB, the new one 2.3 MB); the other steps leave room for everything
LIMIT=8
ROOM=20
ORIGIN_URL="http://127.0.0.1:8899"

ORIGIN_PID=""
ADB_SERIAL=""
STARTED_EMULATOR=""
STARTED_SIMULATOR=""
IOS_UDID=""
BUILT_CHECK_CORE=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  if [ -n "$ADB_SERIAL" ]; then
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8898 >/dev/null 2>&1
    # only the emulator this script started is shut down again
    [ -z "$STARTED_EMULATOR" ] || "$ADB" -s "$ADB_SERIAL" emu kill >/dev/null 2>&1
  fi
  [ -z "$STARTED_SIMULATOR" ] || xcrun simctl shutdown "$IOS_UDID" >/dev/null 2>&1
  restore_core
  # what stays in rust/dist is the core that is shipped, not the check core
  if [ -n "$BUILT_CHECK_CORE" ] && [ "${RNCV_KEEP_CHECK_CORE:-0}" != 1 ]; then
    local platform
    for platform in $BUILT_CHECK_CORE; do
      bash "$REPO/scripts/rust/build.sh" "$platform" >"$EVIDENCE/rust-build-shipped-$platform.log" 2>&1 ||
        echo "the shipped core for $platform was not rebuilt (see rust-build-shipped-$platform.log)" >&2
    done
  fi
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
  expect "a run in the index mode is accepted" good pass
  expect "the option was off" option-off fail "the option (rustPlayback) was off"
  expect "the option was off: not the index mode" option-off fail "not core-index"
  expect "a urlKeyExtractor was set" extractor fail "a urlKeyExtractor was set"
  expect "a custom policy keeps the registry" custom-policy fail "not a built-in one"
  expect "the seed run was already in the index mode" seed-index fail "was in the index mode"
  expect "a video was downloaded again" redownload fail "the origin was asked for /ts/seg004.ts"
  expect "the old registry file was changed" registry-changed fail "the registry file changed"
  expect "the app was active while it should be blocked" js-active fail "while it was blocked"
  expect "more bytes than the limit" over-limit fail "the limit is 8 MB"
  expect "the kill came with nothing in flight" no-part fail "nothing was in flight"
  expect "the process was asked to stop" not-killed fail "kill.txt does not say"
  expect "a file the index does not list" mismatch fail "is on disk and not in the index"
  expect "a part file left after the restart" part-left fail "part files left"
  [ "$FAILURES" = 0 ]
  exit
fi

# --- the device -----------------------------------------------------------------

# one cell ------------------------------------------------------------------

# --- Android --------------------------------------------------------------------

# --- iOS ------------------------------------------------------------------------

# --- run ------------------------------------------------------------------------

restore_core
for cell in $CELLS; do
  run_cell "${cell%%:*}" "${cell##*:}"
done

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $NAME: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
