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
# Run one platform at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: every run was measured and answered by the right server. Exit 1: not.
# Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

PLATFORM="${1:-}"
case "$PLATFORM" in
  android | ios) ;;
  *) die "usage: rust-compare.sh android|ios" ;;
esac

CELL="rust-compare-$PLATFORM"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE" "$REPO/artifacts/release"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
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
  exit 2
}

start_origin() {
  # $1: the log of this run
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    not_run "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$1" >"$1.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$1" 2>/dev/null; do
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

# wait_for_done <log> <command that succeeds while the app is alive>
wait_for_done() {
  local log="$1" limit=$((SECONDS + RUN_LIMIT))
  shift
  while [ "$SECONDS" -lt "$limit" ]; do
    grep -qE '"step":"(done|failed)"' "$log" && return 0
    "$@" || return 1
    sleep 1
  done
  return 1
}

# --- the apps -------------------------------------------------------------------

DEVICE=""
PACKAGE=""
BUNDLE=""
EXE=""
PRODUCT=""
APK=""

prepare_android() {
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for Android does not build (see rust-build.log)"
  android_app_build example arm64-v8a "$EVIDENCE/build.log" ||
    not_run "the Android Release build failed (see build.log)"
  APK="$REPO/example/android/app/build/outputs/apk/release/app-release.apk"
  PACKAGE="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$REPO/example/android/app/build.gradle")"
  DEVICE="$(android_device | tail -1)"
  [ -n "$DEVICE" ] || not_run "no Android emulator could be booted"
  ADB_SERIAL="$DEVICE"
  "$ADB" -s "$DEVICE" install -r "$APK" >"$EVIDENCE/install.log" 2>&1 ||
    not_run "install failed (see install.log)"
  "$ADB" -s "$DEVICE" shell input keyevent KEYCODE_WAKEUP
  "$ADB" -s "$DEVICE" shell wm dismiss-keyguard >/dev/null 2>&1
  "$ADB" -s "$DEVICE" logcat -G 8M >/dev/null 2>&1
}

prepare_ios() {
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    not_run "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  DEVICE="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  DEVICE="$(RNCV_IOS_UDID="$DEVICE" ios_device)" || not_run "no iOS simulator could be booted"
  ios_app_build example iphonesimulator with "$EVIDENCE/build.log" ||
    not_run "the iOS Release build failed (see build.log)"
  PRODUCT="$(ios_app_product example iphonesimulator with)"
  BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$PRODUCT/Info.plist")"
  EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$PRODUCT/Info.plist")"
}

# run_android <core 0|1> <n>: one run; leaves origin-<core>-<n>.log, mem-<core>-<n>.csv, core-<core>-<n>.log
run_android() {
  local core="$1" n="$2" tag="$1-$2" pid
  local adb=("$ADB" -s "$DEVICE")
  start_origin "$EVIDENCE/origin-$tag.log"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null || not_run "adb reverse failed"
  "${adb[@]}" shell pm clear "$PACKAGE" >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://compare?core=$core'" \
    >"$EVIDENCE/launch-$tag.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')"
  [ -n "$pid" ] || return 1
  (
    while true; do
      kb="$("${adb[@]}" shell dumpsys meminfo "$pid" 2>/dev/null | awk '/TOTAL PSS:/ {print $3; exit} /^ *TOTAL +[0-9]/ {print $2; exit}')"
      [ -z "$kb" ] || echo "$(node -p 'Date.now()'),$kb" >>"$EVIDENCE/mem-$tag.csv"
      sleep 1
    done
  ) &
  SAMPLER_PID=$!
  alive() { [ "$("${adb[@]}" shell pidof "$PACKAGE" | tr -d '\r')" = "$pid" ]; }
  wait_for_done "$EVIDENCE/origin-$tag.log" alive
  local status=$?
  kill "$SAMPLER_PID" 2>/dev/null
  wait "$SAMPLER_PID" 2>/dev/null
  SAMPLER_PID=""
  "${adb[@]}" logcat -d -v threadtime --pid="$pid" 2>/dev/null | grep -F 'APPLOG ' | grep -F rncv-core \
    >"$EVIDENCE/core-$tag.log"
  "${adb[@]}" shell am force-stop "$PACKAGE"
  stop_origin
  return "$status"
}

run_ios() {
  local core="$1" n="$2" tag="$1-$2" pid since
  start_origin "$EVIDENCE/origin-$tag.log"
  xcrun simctl uninstall "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$DEVICE" "$PRODUCT" || not_run "install failed"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$DEVICE" "$BUNDLE" -RNCV_COMPARE 1 -RNCV_CORE "$core" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || return 1
  (
    while true; do
      kb="$(ps -o rss= -p "$pid" 2>/dev/null | tr -d ' ')"
      [ -z "$kb" ] || echo "$(node -p 'Date.now()'),$kb" >>"$EVIDENCE/mem-$tag.csv"
      sleep 1
    done
  ) &
  SAMPLER_PID=$!
  alive() { kill -0 "$pid" 2>/dev/null; }
  wait_for_done "$EVIDENCE/origin-$tag.log" alive
  local status=$?
  kill "$SAMPLER_PID" 2>/dev/null
  wait "$SAMPLER_PID" 2>/dev/null
  SAMPLER_PID=""
  xcrun simctl spawn "$DEVICE" log show --start "$since" --style compact --info \
    --predicate "process == \"$EXE\"" 2>/dev/null | grep -F 'APPLOG ' >"$EVIDENCE/core-$tag.log"
  xcrun simctl terminate "$DEVICE" "$BUNDLE" >/dev/null 2>&1
  stop_origin
  return "$status"
}

# --- the figures ----------------------------------------------------------------

# figures <platform> <folder> <runs>: reads the logs of every run; writes
# figures.json beside them; prints PASS or FAIL lines.
figures() {
  node - "$1" "$2" "$3" "$CELL" <<'JS'
const [platform, folder, runs, cell] = process.argv.slice(2);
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

const perRun = { off: [], on: [] };
for (const core of ['0', '1']) {
  const option = core === '1' ? 'on' : 'off';
  for (let n = 1; n <= Number(runs); n += 1) {
    const tag = `${core}-${n}`;
    const origin = lines(`origin-${tag}.log`).map(json).filter(Boolean);
    const reports = origin.filter((line) => line.report);
    const at = (step) => reports.find((line) => line.report.step === step);
    const done = at('done');
    const name = `run ${option} ${n}`;
    if (!done) {
      check(name, `the app did not finish (${at('failed')?.report.error ?? 'no report'})`);
      continue;
    }
    const coreLog = lines(`core-${tag}.log`)
      .map((line) => json(line.slice(line.indexOf('APPLOG ') + 7)))
      .filter(Boolean);
    const coreRequests = coreLog.filter((line) => line.event === 'request' && line.status >= 200 && line.status < 300).length;
    const js = Number(done.report.jsRequests);
    const answered = coreRequests > 0 && js === 0 ? 'core' : js > 0 && coreRequests === 0 ? 'js' : 'unclear';
    const wanted = option === 'on' ? 'core' : 'js';
    console.log(`INFO ${cell} ${name}: answered by ${answered} (core lines ${coreRequests}, JavaScript requests ${js})`);
    check(`${name} was answered by the ${wanted === 'core' ? 'Rust core' : 'JavaScript proxy'}`, answered === wanted ? '' : `answered by ${answered}`);

    const media = (from, to) =>
      origin.filter(
        (line) => line.ts > from && line.ts <= to && line.method && !line.report && /\/ts\/seg\d+\.ts$/.test(line.path)
      ).length;
    const first = media(at('hd-played').ts, at('start-time').ts);
    const again = media(at('replay-start').ts, at('replay-end').ts);
    const memory = lines(`mem-${tag}.csv`)
      .map((line) => line.split(',').map(Number))
      .filter(([ts]) => ts >= at('hd-playing').ts && ts <= at('hd-played').ts)
      .map(([, kb]) => kb);
    const heap = at('js-heap').report;
    perRun[option].push({
      ttfb: Number(at('ttfb').report.ms),
      heap: Number(heap.measured) === 1 ? Number(heap.bytes) / 1e6 : undefined,
      memory: memory.length ? Math.max(...memory) / 1024 : undefined,
      hit: first > 0 ? (1 - again / first) * 100 : undefined,
      start: Number(at('start-time').report.ms),
      ok: at('hd-played').report.ok === '1' && at('start-time').report.ok === '1' && at('replay-end').report.ok === '1',
    });
    check(`${name} played everything it measured`, perRun[option].at(-1).ok ? '' : 'a video did not play');
  }
}

const result = {};
const measurements = {
  ttfb: ['time to first byte', 'ms'],
  heap: ['javascript memory while scrolling', 'MB'],
  memory: ['peak memory on 1080p hls', 'MB'],
  hit: ['cache hit rate', '%'],
  start: ['start time', 'ms'],
};
for (const option of ['off', 'on']) {
  for (const [key, [measurement, unit]] of Object.entries(measurements)) {
    const values = perRun[option].map((run) => run[key]).filter((value) => value !== undefined);
    result[`${measurement}|${option}`] = {
      measurement,
      unit,
      runs: values.length,
      figure: values.length >= Number(runs) ? Math.round(median(values) * 10) / 10 : undefined,
      all: values,
    };
  }
}
fs.writeFileSync(`${folder}/figures.json`, JSON.stringify({ platform, figures: result }, null, 2));
process.exit(failures ? 1 : 0);
JS
}

# write_report: both platforms' latest figures into the committed report
write_report() {
  node - "$REPO" <<'JS'
const [repo] = process.argv.slice(2);
const fs = require('fs');
const measurements = [
  ['time to first byte', 'ms', 'lower'],
  ['JavaScript memory while scrolling', 'MB', 'lower'],
  ['peak memory on 1080p HLS', 'MB', 'lower'],
  ['cache hit rate', '%', 'higher'],
  ['start time', 'ms', 'lower'],
];
const load = (platform) => {
  try {
    return JSON.parse(fs.readFileSync(`${repo}/artifacts/release/comparison-${platform}.json`, 'utf8'));
  } catch {
    return undefined;
  }
};
const data = { android: load('android'), ios: load('ios') };
const figure = (platform, measurement, option) => data[platform]?.figures[`${measurement.toLowerCase()}|${option}`];
const rows = [];
const bar = [];
const notMeeting = [];
for (const [measurement, unit, better] of measurements) {
  for (const platform of ['android', 'ios']) {
    const values = {};
    for (const option of ['off', 'on']) {
      const found = figure(platform, measurement, option);
      values[option] = found?.figure;
      const text =
        found?.figure !== undefined
          ? `| ${measurement} | ${platform} | ${option} | ${found.figure} | ${unit} | ${found.runs} | virtual-device |`
          : `| ${measurement} | ${platform} | ${option} | not measured: ${
              data[platform] ? 'the engine or the harness gave no figure in every run' : `not run on ${platform} (see Limits)`
            } | ${unit} | 0 | virtual-device |`;
      rows.push(text);
    }
    let meets = 'n/a';
    let note = 'a figure is missing';
    if (values.off !== undefined && values.on !== undefined) {
      const holds = better === 'lower' ? values.on <= values.off : values.on >= values.off;
      meets = holds ? 'yes' : 'no';
      note = holds ? '' : 'the core is worse: does not meet the bar';
      if (!holds) {
        notMeeting.push(`${measurement} on ${platform} (core ${values.on} ${unit}, JavaScript proxy ${values.off} ${unit})`);
      }
    }
    bar.push(`| ${measurement} | ${platform} | ${values.off ?? ''} | ${values.on ?? ''} | ${meets} | ${note} |`);
  }
}
const when = (platform) => (data[platform] ? `measured ${data[platform].measured ?? ''}`.trim() : 'not measured');
const text = `# Rust core against the JavaScript proxy

Five measurements of the same Release build of \`example/\`, once with \`rustPlayback\` off (the JavaScript
proxy) and once on (the Rust core), three runs each; a figure is the median of its runs. Every number is of a
virtual device (an Android emulator, an iOS simulator on this Mac) and is labelled so: it says nothing about a
phone. Written by \`bash scripts/acceptance/rust-compare.sh <platform>\`; the evidence of each run, including which
server answered it, is in \`artifacts/acceptance/<run>-rust-compare-<platform>/\`.

Android: ${when('android')}. iOS: ${when('ios')}.

## Figures

| measurement | platform | option | figure | unit | runs | label |
|---|---|---|---|---|---|---|
${rows.join('\n')}

## Bar

The bar is that the core is no worse than the JavaScript proxy on a figure. A figure where it is worse is named
here, and fixing it is a new pitch.

| measurement | platform | JavaScript proxy | core | meets the bar | note |
|---|---|---|---|---|---|
${bar.join('\n')}

${notMeeting.length ? `### Not meeting the bar\n\n${notMeeting.map((line) => `- ${line}`).join('\n')}\n` : '### Not meeting the bar\n\nNone of the figures measured.\n'}
## How each figure is taken

- **time to first byte**: from the app asking the proxy for a segment that nobody has cached until the answer
  begins (\`fetch\` resolves), local test origin.
- **JavaScript memory while scrolling**: peak Hermes heap in use (\`js_allocatedBytes\`) while a list scrolls and
  two playlists and five segments are fetched through the proxy.
- **peak memory on 1080p HLS**: peak resident memory of the whole app process, read from outside every second
  (Android: \`dumpsys meminfo\` total PSS; iOS simulator: \`ps\` resident size), while 8 seconds of a 1080p
  MPEG-TS stream play.
- **cache hit rate**: one minus the segments the origin was asked for when the same video plays a second time,
  over those it was asked for the first time.
- **start time**: from giving the player the address, cache empty, until the player's first progress.

## Limits

- Virtual devices only. A simulator shares this Mac's memory management, so its figures differ from a phone's.
- The origin is local (loopback), so network time is almost nothing: the figures tell the cost of the proxies,
  not of a network.
- Three runs. A difference smaller than the spread of the runs is not a difference; each run's own figure is in
  \`figures.json\` of its evidence folder.
`;
fs.writeFileSync(`${repo}/docs/baseline/rust-release-comparison.md`, text);
JS
}

# --- run ------------------------------------------------------------------------

restore_core
"prepare_$PLATFORM"
status=0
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

if [ "$status" != 0 ] || [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: every run was measured and answered by the right server, evidence in ${EVIDENCE#"$REPO"/}" |
  tee -a "$EVIDENCE/result.txt"
