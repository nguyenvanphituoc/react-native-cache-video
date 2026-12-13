#!/usr/bin/env bash
# rust-compare only: the launches and the figures of the core as the default engine.
# Sourced by rust-compare.sh; do not run it.

# run_only_android <tag> <query of the app's address>
run_only_android() {
  local tag="$1" query="$2" pid
  local adb=("$ADB" -s "$DEVICE")
  start_origin "$EVIDENCE/origin-only-$tag.log"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null || not_run "adb reverse failed"
  "${adb[@]}" shell am force-stop "$PACKAGE"
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://core-only?$query'" \
    >"$EVIDENCE/launch-only-$tag.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')"
  [ -n "$pid" ] || return 1
  alive() { [ "$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')" = "$pid" ]; }
  wait_for_done "$EVIDENCE/origin-only-$tag.log" alive
  local status=$?
  # the device log is written a moment after the app's last report
  sleep 4
  "${adb[@]}" logcat -d -v threadtime --pid="$pid" 2>/dev/null | grep -F 'APPLOG ' | grep -F rncv-core \
    >"$EVIDENCE/core-only-$tag.log"
  "${adb[@]}" shell am force-stop "$PACKAGE"
  stop_origin
  return "$status"
}

run_only_ios() {
  local tag="$1" query="$2" pid since args=() pair
  start_origin "$EVIDENCE/origin-only-$tag.log"
  xcrun simctl terminate "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  for pair in ${query//&/ }; do
    args+=("-RNCV_$(echo "${pair%%=*}" | tr '[:lower:]' '[:upper:]')" "${pair#*=}")
  done
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$DEVICE" "$BUNDLE" -RNCV_CORE_ONLY 1 "${args[@]}" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || return 1
  alive() { kill -0 "$pid" 2>/dev/null; }
  wait_for_done "$EVIDENCE/origin-only-$tag.log" alive
  local status=$?
  # the device log is written a moment after the app's last report
  sleep 4
  xcrun simctl spawn "$DEVICE" log show --start "$since" --style compact --info \
    --predicate "process == \"$EXE\"" 2>/dev/null | grep -F 'APPLOG ' >"$EVIDENCE/core-only-$tag.log"
  xcrun simctl terminate "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  stop_origin
  return "$status"
}

# only_figures <platform> <folder>: reads the logs of the four perf launches and
# the round-trip launch, writes only-figures.json; prints PASS or FAIL lines.
only_figures() {
  node - "$1" "$2" "$CELL" <<'JS'
const [platform, folder, cell] = process.argv.slice(2);
const fs = require('fs');
const lines = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
let failures = 0;
const check = (name, problem) => {
  failures += problem ? 1 : 0;
  console.log(`${problem ? 'FAIL' : 'PASS'} ${cell} ${name}${problem ? `: ${problem}` : ''}`);
};
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const reportsOf = (tag) =>
  lines(`origin-only-${tag}.log`)
    .map(json)
    .filter((line) => line?.report)
    .map((line) => line.report);

const figures = {};
for (const engine of ['js', 'core']) {
  for (const thread of ['idle', 'busy']) {
    const tag = `${engine}-${thread}`;
    const reports = reportsOf(tag);
    const name = `perf ${engine} ${thread}`;
    const done = reports.some((report) => report.step === 'perf-done');
    if (!done) {
      check(name, `the app did not finish (${reports.find((r) => r.step === 'failed')?.error ?? 'no report'})`);
      continue;
    }
    const coreRequests = lines(`core-only-${tag}.log`)
      .map((line) => json(line.slice(line.indexOf('APPLOG ') + 7)))
      .filter((line) => line?.event === 'request' || line?.event === 'download').length;
    const wanted = engine === 'core';
    check(
      `${name} was answered by the ${wanted ? 'Rust core' : 'JavaScript proxy'}`,
      wanted === coreRequests > 0 ? '' : `${coreRequests} request or download lines of the core`
    );
    const ttfb = reports.filter((r) => r.step === 'perf-ttfb' && r.status === '200').map((r) => Number(r.ms));
    const speed = reports
      .filter((r) => r.step === 'perf-prefetch' && Number(r.ms) > 0 && Number(r.segments) > 0)
      .map((r) => (Number(r.segments) / (Number(r.ms) / 1000)));
    const prefetched = reports.filter((r) => r.step === 'perf-prefetch');
    figures[tag] = {
      // how many segments each prefetch wrote of the listed ones, and how long its call took to return
      written: { all: prefetched.map((r) => Number(r.segments)), listed: Number(prefetched[0]?.listed ?? 0), calledMs: prefetched.map((r) => Number(r.calledMs)) },
      ttfb: { unit: 'ms', all: ttfb, figure: ttfb.length >= 3 ? Math.round(median(ttfb) * 10) / 10 : undefined },
      speed: { unit: 'segments/s', all: speed, figure: speed.length >= 3 ? Math.round(median(speed) * 10) / 10 : undefined },
    };
    check(`${name} measured every figure`, ttfb.length >= 3 && speed.length >= 3 ? '' : `ttfb ${ttfb.length} of 3, prefetch ${speed.length} of 3`);
  }
}
const trips = reportsOf('roundtrip').filter((r) => r.step === 'roundtrip');
const answered = trips.filter((r) => Number(r.ms) >= 0).map((r) => Number(r.ms));
const timeout = Number(trips[0]?.timeout ?? 2000);
check('eviction round trip', answered.length >= 3 ? '' : `${answered.length} of 3 rounds were answered`);
const result = {
  platform,
  figures,
  roundtrip: { unit: 'ms', all: answered, timeout, figure: answered.length >= 3 ? Math.round(median(answered)) : undefined },
};
fs.writeFileSync(`${folder}/only-figures.json`, JSON.stringify(result, null, 2));
process.exit(failures ? 1 : 0);
JS
}
