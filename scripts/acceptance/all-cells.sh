#!/usr/bin/env bash
# The four Release cells of the host apps, one after the other: `example` and
# `example-expo` on iOS and on Android, each by release-cells.sh. Every cell is
# run, whatever an earlier one said.
#
#   bash scripts/acceptance/all-cells.sh
#
# Exit 0: all four hold. Exit 1: a cell did not; the last line names each one and
# its exit code. Screenshots still have to be looked at, as for a single cell.
set -uo pipefail

[ $# -eq 0 ] || {
  echo "usage: all-cells.sh" >&2
  exit 2
}

HERE="$(cd "$(dirname "$0")" && pwd)"
FAILED=""
for cell in cli-ios cli-android expo-ios expo-android; do
  echo "######## $cell"
  status=0
  bash "$HERE/release-cells.sh" "$cell" || status=$?
  [ "$status" = 0 ] || FAILED="$FAILED $cell(exit $status)"
done

if [ -n "$FAILED" ]; then
  echo "FAIL all-cells:$FAILED"
  exit 1
fi
echo "PASS all-cells: the four cells hold"
