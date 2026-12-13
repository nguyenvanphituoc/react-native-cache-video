#!/usr/bin/env bash
# rust-index: the steps of one cell.
# Sourced by rust-index.sh; do not run it.

origin_mode() { curl -s "$ORIGIN_URL/__mode?set=$1" >/dev/null; }

mark() { curl -s "$ORIGIN_URL/rncv/report?step=mark&label=$1" >/dev/null; }

# wait_for <text of an origin log line> <seconds> — 1 when the app said it failed
wait_for() {
  local limit=$((SECONDS + $2))
  while [ "$SECONDS" -lt "$limit" ]; do
    grep -qF "$1" "$EVIDENCE/origin.log" && return 0
    grep -qF '"step":"ix-failed"' "$EVIDENCE/origin.log" && return 1
    sleep 1
  done
  return 1
}

# snapshot <label>: a mark in the origin log, the app's files, the index and a
# hash of the old registry file
snapshot() {
  local files="$EVIDENCE/snap-$1.files" index registry
  mark "$1"
  dev_files >"$files"
  rm -f "$EVIDENCE/snap-$1.index" "$EVIDENCE/snap-$1.registry"
  index="$(awk '{p = substr($0, index($0, " ") + 1); if (p ~ /\/rncv-core-index\.json$/) {print p; exit}}' "$files")"
  [ -z "$index" ] || dev_cat "$index" >"$EVIDENCE/snap-$1.index"
  registry="$(awk '{p = substr($0, index($0, " ") + 1); if (p ~ /\/react-native-cache-video$/) {print p; exit}}' "$files")"
  if [ -n "$registry" ]; then
    dev_cat "$registry" | shasum -a 256 | cut -d' ' -f1 >"$EVIDENCE/snap-$1.registry"
  else
    echo absent >"$EVIDENCE/snap-$1.registry"
  fi
}

# step <name> <core> <extractor> <policy> <limit>: launches the app in a step
# and gives the process id
step() {
  note "step $1 (option $2, extractor $3, policy $4, limit $5)"
  app_launch "$@"
}

# run_cell <app> <platform>
run_cell() {
  APP="$1"
  PLATFORM="$2"
  local label="$APP-$PLATFORM"
  case "$label" in
    example-android) label=cli-android ;;
    example-expo-android) label=expo-android ;;
    example-ios) label=cli-ios ;;
    example-expo-ios) label=expo-ios ;;
  esac
  CELL="rust-index-$label"
  EVIDENCE="$REPO/artifacts/acceptance/$STAMP-$CELL"
  mkdir -p "$EVIDENCE"
  note "evidence in ${EVIDENCE#"$REPO"/}"
  "device_$PLATFORM"
  start_origin
  mark begin

  local pid
  # (b) the default proxy caches; the app writes its registry when it stops
  step seed 0 0 lfu "$ROOM" >/dev/null
  wait_for '"step":"ix-done","run":"seed"' 200 || note "the seed run did not finish"
  snapshot seeded
  app_stop

  # the option on, the origin cut
  origin_mode stopped
  mark upgrade-begin
  step upgrade "$CORE" "$EXTRACTOR" lfu "$ROOM" >/dev/null
  wait_for '"step":"ix-done","run":"upgrade"' 200 || note "the upgrade run did not finish"
  mark upgrade-end
  snapshot upgraded
  app_stop
  origin_mode normal

  # (c) the limit, JavaScript blocked
  snapshot limit-before
  # a slow origin: the new video arrives during the block, not before it
  origin_mode slow
  step limit "$CORE" "$EXTRACTOR" lfusize "$LIMIT" >/dev/null
  if wait_for '"step":"ix-blocking","run":"limit"' 90; then
    # the core goes on fetching; the index is written every 5 s
    wait_for '/fmp4/seg009' 22 >/dev/null
    sleep 7
    snapshot limit-during
    app_screenshot "$EVIDENCE/limit-during.png"
    wait_for '"step":"ix-unblocked","run":"limit"' 60 || note "the app did not come back from the block"
  else
    note "the app never said it blocks"
  fi
  origin_mode normal
  snapshot limit-after
  app_stop

  # (a) a real kill in the middle of a slow download
  origin_mode slow
  step kill "$CORE" "$EXTRACTOR" lfu "$ROOM" >/dev/null
  if wait_for '"step":"ix-downloading","run":"kill"' 90; then
    local waited=0
    # not `dev_files | grep -q`: grep closes the pipe early, and pipefail then
    # reports the listing as failed
    while :; do
      dev_files >"$EVIDENCE/.poll"
      grep -q '\.core\.part$' "$EVIDENCE/.poll" && break
      waited=$((waited + 1))
      [ "$waited" -lt 90 ] || break
      sleep 1
    done
    rm -f "$EVIDENCE/.poll"
  fi
  pid="$(app_pid)"
  app_screenshot "$EVIDENCE/kill-before.png"
  if [ -n "$pid" ]; then
    app_kill9 "$pid"
    sleep 1
    if [ -z "$(app_pid)" ]; then
      echo "killed $pid gone" >"$EVIDENCE/kill.txt"
    else
      echo "killed $pid still running" >"$EVIDENCE/kill.txt"
    fi
  else
    echo "no process to kill" >"$EVIDENCE/kill.txt"
  fi
  snapshot killed
  origin_mode normal
  app_stop

  # the next start
  step verify "$CORE" "$EXTRACTOR" lfu "$ROOM" >/dev/null
  wait_for '"step":"ix-done","run":"verify"' 90 || note "the verify run did not finish"
  snapshot restarted
  app_stop

  app_collect
  judge "$EVIDENCE" | tee -a "$EVIDENCE/result.txt"
  [ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))
  kill "$ORIGIN_PID" 2>/dev/null
  ORIGIN_PID=""
}
