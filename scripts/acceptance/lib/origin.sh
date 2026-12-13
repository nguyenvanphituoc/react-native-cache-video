#!/usr/bin/env bash
# The local test origin, shared by the acceptance scripts.
# Sourced by rust-compare.sh, rust-only.sh, rust-cells.sh and rust-index.sh; do not run it.

start_origin() {
  # $1: the log of this run (default: $EVIDENCE/origin.log)
  local log="${1:-$EVIDENCE/origin.log}"
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    not_run "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$log" >"$log.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$log" 2>/dev/null; do
    if ! kill -0 "$ORIGIN_PID" 2>/dev/null || [ "$waited" -ge 20 ]; then
      ORIGIN_PID=""
      not_run "the test origin did not start (are ports 8898 and 8899 free?)"
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
}

stop_origin() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  wait "$ORIGIN_PID" 2>/dev/null
  ORIGIN_PID=""
}
