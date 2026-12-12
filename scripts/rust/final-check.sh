#!/usr/bin/env bash
# The finished Rust core: its size once more, and the written report.
#
#   final-check.sh size-android   build with and without the core, then measure
#   final-check.sh size-ios       at most 3 MB per processor type
#   final-check.sh report         docs/baseline/rust-playback-report.md has one
#                                 row per Release run cell, a reason where a cell
#                                 is not accepted, stored evidence where it is,
#                                 and no performance figure
#
# RNCV_REPORT names another report file. Run one check at a time.
# Exit 0: the check holds. Exit 1: it does not.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"

size() {
  local evidence
  evidence="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-rust-final-size-$1"
  mkdir -p "$evidence"
  echo "evidence in ${evidence#"$REPO"/}"
  bash "$REPO/scripts/rust/measure.sh" "$1" 2>&1 | tee "$evidence/size.txt"
  exit "${PIPESTATUS[0]}"
}

report() {
  node - "$REPO" "${RNCV_REPORT:-$REPO/docs/baseline/rust-playback-report.md}" <<'JS'
const [repo, file] = process.argv.slice(2);
const fs = require('fs');
const path = require('path');
const problems = [];
let text = '';
try {
  text = fs.readFileSync(file, 'utf8');
} catch {
  problems.push(`no report at ${file}`);
}

// | `<cell>` | accepted or not accepted | `<evidence folder>` | reason |
for (const cell of ['cli-ios', 'cli-android', 'expo-ios', 'expo-android']) {
  const rows = text.split('\n').filter((line) => line.startsWith(`| \`${cell}\` |`));
  if (rows.length !== 1) {
    problems.push(`${cell}: ${rows.length} rows, wanted one`);
    continue;
  }
  const [, , result, evidence, reason] = rows[0].split('|').map((part) => part.trim());
  if (result === 'not accepted') {
    if (!reason || reason === '-') {
      problems.push(`${cell}: not accepted without a reason`);
    }
  } else if (result === 'accepted') {
    const folder = (evidence ?? '').replace(/`/g, '');
    let stored = '';
    try {
      stored = fs.readFileSync(path.join(repo, folder, 'result.txt'), 'utf8');
    } catch {}
    if (!stored.includes(`\nPASS rust-${cell}: `)) {
      problems.push(`${cell}: accepted, but '${folder}' holds no passing run of it`);
    }
  } else {
    problems.push(`${cell}: result '${result}' is neither accepted nor not accepted`);
  }
}

// a duration, a rate or a comparison of speed is a performance figure
const figure =
  /(^|[^\w./-])\d+([.,]\d+)?\s?(ms|milliseconds?|s|secs?|seconds?|mins?|minutes?|fps|[kmg]b\/s|[kmg]bps)(?![\w/])|\b(faster|slower)\b/i;
text.split('\n').forEach((line, index) => {
  if (figure.test(line)) {
    problems.push(`line ${index + 1} holds a performance figure: ${line.trim().slice(0, 80)}`);
  }
});

for (const problem of problems) {
  console.log(`FAIL report ${problem}`);
}
if (!problems.length) {
  console.log('PASS report four cells, each backed or explained, no performance figure');
}
process.exit(problems.length ? 1 : 0);
JS
}

case "${1:-}" in
  size-android) size android ;;
  size-ios) size ios ;;
  report) report ;;
  *)
    echo "usage: final-check.sh size-android|size-ios|report" >&2
    exit 1
    ;;
esac
