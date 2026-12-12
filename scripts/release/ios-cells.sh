#!/usr/bin/env bash
# Both host apps in Release on the iOS simulator, each playing and seeking
# through the Rust core: the two iOS cells of scripts/acceptance/rust-cells.sh,
# one after the other (one simulator run at a time on this machine).
#
#   ios-cells.sh
#
# Exit 0: both cells hold. Exit 1: one does not. Exit 2: one could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
status=0
for cell in cli-ios expo-ios; do
  bash "$REPO/scripts/acceptance/rust-cells.sh" "$cell"
  result=$?
  echo "== $cell exit $result"
  # the worst answer wins: 1 (does not hold) over 2 (could not run) over 0
  case "$result:$status" in
    0:*) ;;
    1:*) status=1 ;;
    *:0) status=$result ;;
  esac
done
exit "$status"
