#!/usr/bin/env bash
# The Rust core against the JavaScript proxy: five measurements, option off and
# on, three runs each, in a Release build of example/ on a simulator or emulator.
#
#   rust-compare.sh android|ios
#
# The app measures itself (see example/src/components/Compare.tsx) and reports to
# the test origin; this script reads the memory of its process from outside and
# the origin's own log for the cache hit rate. Every run also says which server
# answered it: the core's own log lines (and no request in JavaScript) with the
# option on, requests in JavaScript (and no core line) with it off. A run that
# was answered by the other one fails the cell.
#
# The figures are of a virtual device and say so. They are written to
# artifacts/release/comparison-<platform>.json and into
# docs/baseline/rust-release-comparison.md, which holds both platforms' figures
# that exist. A figure where the core is worse is named there as not meeting the
# bar; that is a result, not a failure of this script.
#
# `rust-compare.sh <platform> only` runs only the second part: the Rust core as the
# default engine (docs/baseline/rust-only-perf.md). In one Release build of
# example/ (see the `perf` and `roundtrip` steps of example/src/components/CoreOnlyPanel.tsx)
# it measures, for the JavaScript proxy and the core, with the JavaScript thread
# idle and then busy (blocked 80 ms of every 100 ms):
#   time to first byte of a segment nobody has cached (ms), and
#   prefetch speed of one video (segments per second);
# each three times in one launch, and the round trip of an eviction request (ms:
# from the core's `eviction_request` to the `eviction` it causes) in three rounds.
# Without `only` both parts run. The figures are of virtual devices.
#
# Run one platform at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: every run was measured and answered by the right server. Exit 1: not.
# Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

PLATFORM="${1:-}"
SCOPE="${2:-all}"
case "$PLATFORM" in
  android | ios) ;;
  *) die "usage: rust-compare.sh android|ios [only]" ;;
esac
case "$SCOPE" in all | only) ;; *) die "usage: rust-compare.sh android|ios [only]" ;; esac

CELL="rust-compare-$PLATFORM"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE" "$REPO/artifacts/release"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
ACCEPTANCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ACCEPTANCE_DIR/lib/origin.sh"
. "$ACCEPTANCE_DIR/lib/origin.sh"
. "$ACCEPTANCE_DIR/lib/compare-apps.sh"
. "$ACCEPTANCE_DIR/lib/compare-figures.sh"
. "$ACCEPTANCE_DIR/lib/compare-only.sh"
. "$ACCEPTANCE_DIR/lib/compare-only-report.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

RUNS=3
RUN_LIMIT=240
ORIGIN_PID=""
SAMPLER_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  [ -z "$SAMPLER_PID" ] || kill "$SAMPLER_PID" 2>/dev/null
  [ -z "$ADB_SERIAL" ] || "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
  restore_core
}
trap cleanup EXIT
trap 'exit 1' INT TERM

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  if [ "$SCOPE" = only ]; then
    node -e '
      const fs = require("fs");
      const [out, reason] = process.argv.slice(1);
      fs.writeFileSync(out, JSON.stringify({ notRun: reason, measured: new Date().toISOString().slice(0, 10) }, null, 2));
    ' "$REPO/artifacts/release/only-perf-$PLATFORM.json" "$*"
    write_only_report
  fi
  exit 2
}

# --- the apps -------------------------------------------------------------------

DEVICE=""
PACKAGE=""
BUNDLE=""
EXE=""
PRODUCT=""
APK=""

# --- the figures ----------------------------------------------------------------

# --- the core as the default engine: idle and busy ------------------------------

# --- run ------------------------------------------------------------------------

restore_core
"prepare_$PLATFORM"
status=0
if [ "$SCOPE" = all ]; then
for core in 0 1; do
  for n in $(seq 1 "$RUNS"); do
    note "run $n of $RUNS, option $([ "$core" = 1 ] && echo on || echo off)"
    "run_$PLATFORM" "$core" "$n" || {
      fail run RUN_FAILED "option $core run $n: the app did not finish (see origin-$core-$n.log)"
      status=1
    }
  done
done

figures "$PLATFORM" "$EVIDENCE" "$RUNS" | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || status=1
if [ -s "$EVIDENCE/figures.json" ]; then
  node -e '
    const fs = require("fs");
    const [file, out] = process.argv.slice(1);
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    data.measured = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(out, JSON.stringify(data, null, 2));
  ' "$EVIDENCE/figures.json" "$REPO/artifacts/release/comparison-$PLATFORM.json"
  write_report
  note "docs/baseline/rust-release-comparison.md written"
fi
fi

run_only || status=1

if [ "$status" != 0 ] || [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: every run was measured and answered by the right server, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
