#!/usr/bin/env bash
# The cells of the Rust core as the default engine, in a Release build of one
# host app on one virtual device. One platform and one app at a time.
#
#   rust-only.sh android|ios example|example-expo
#
# Three launches of the app (see example/src/components/CoreOnlyPanel.tsx):
#   removed   `delegate` is passed to `configure`: the banner shows OPTION_REMOVED
#   main      the default core plays HLS and MP4 (the MP4 through reverseProxyURL:
#             its address is on the core port and the core logs the request); a
#             limit of 2 videos and a policy in the app pick the victims, and a
#             protected video is kept; the JavaScript thread is kept busy and
#             the fallback event appears; the log, `dump` and `explainKey` show on
#             the screen; the script sends the app to the background and brings it
#             back
#   verify    the app is killed and opened again: the cache is still there and
#             plays with the origin stopped
# A Release build only: a Debug build is never evidence. Nothing is downloaded.
#
# The outcome of each observation is written to artifacts/release/rust-only-<app>-<platform>.json
# and docs/baseline/rust-only-matrix.md is written from the four files that exist.
# A cell that could not be run is `not accepted` there, with the reason.
#
# Run one cell at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: every observation holds. Exit 1: one does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

REPORT_ONLY=0
[ "${1:-}" = "report" ] && REPORT_ONLY=1
PLATFORM="${1:-}"
APP="${2:-}"
if [ "$REPORT_ONLY" = 0 ]; then
  case "$PLATFORM" in android | ios) ;; *) PLATFORM="" ;; esac
  case "$APP" in example | example-expo) ;; *) APP="" ;; esac
  if [ -z "$PLATFORM" ] || [ -z "$APP" ]; then
    echo "usage: rust-only.sh android|ios example|example-expo   (or: rust-only.sh report)" >&2
    exit 2
  fi
fi

CELL="rust-only-$APP-$PLATFORM"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
[ "$REPORT_ONLY" = 1 ] || mkdir -p "$EVIDENCE" "$REPO/artifacts/release" || exit 2
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
ACCEPTANCE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$ACCEPTANCE_DIR/lib/origin.sh"
. "$ACCEPTANCE_DIR/lib/only-device.sh"
. "$ACCEPTANCE_DIR/lib/only-judge.sh"
. "$ACCEPTANCE_DIR/lib/only-matrix.sh"
[ "$REPORT_ONLY" = 1 ] || note "evidence in ${EVIDENCE#"$REPO"/}"

RESULT_JSON="$REPO/artifacts/release/rust-only-$APP-$PLATFORM.json"
# longest wait for one launch to finish, in seconds
RUN_LIMIT=240

ORIGIN_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  [ -z "$ADB_SERIAL" ] || "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
  restore_core
}
trap cleanup EXIT
trap 'exit 2' INT TERM

# not_run <reason>: the whole cell is not accepted, and the matrix says why
not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  node -e '
    const fs = require("fs");
    const [out, reason, evidence] = process.argv.slice(1);
    fs.writeFileSync(out, JSON.stringify({ notRun: reason, evidence, measured: new Date().toISOString().slice(0, 10) }, null, 2));
  ' "$RESULT_JSON" "$*" "${EVIDENCE#"$REPO"/}"
  write_matrix
  exit 2
}

# --- the apps -------------------------------------------------------------------

DEVICE=""
PACKAGE=""
BUNDLE=""
EXE=""
PRODUCT=""
APK=""

# --- one launch -----------------------------------------------------------------

PID=""
SINCE=""

# --- the observations -----------------------------------------------------------

# --- the matrix -----------------------------------------------------------------

# --- run ------------------------------------------------------------------------

if [ "$REPORT_ONLY" = 1 ]; then
  write_matrix
  echo "docs/baseline/rust-only-matrix.md written"
  exit 0
fi

restore_core
"prepare_$PLATFORM"
run_launches

judge | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))
write_matrix
note "docs/baseline/rust-only-matrix.md written"

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all observations hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
