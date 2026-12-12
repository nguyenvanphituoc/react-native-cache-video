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
  # Xcode does not always notice a changed JavaScript source: bundle again
  find "$RUST_DERIVED/example-iphonesimulator-with" -name 'main.jsbundle*' -delete 2>/dev/null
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


# --- the core as the default engine: idle and busy ------------------------------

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

# write_only_report: both platforms' latest figures into the committed report
write_only_report() {
  node - "$REPO" <<'JS'
const [repo] = process.argv.slice(2);
const fs = require('fs');
const load = (platform) => {
  try {
    return JSON.parse(fs.readFileSync(`${repo}/artifacts/release/only-perf-${platform}.json`, 'utf8'));
  } catch {
    return undefined;
  }
};
const data = { android: load('android'), ios: load('ios') };
const measurements = [
  ['time to first byte', 'ttfb', 'ms', 'lower'],
  ['prefetch speed', 'speed', 'segments/s', 'higher'],
];
const reason = (platform) =>
  data[platform]?.notRun ? `not accepted: ${data[platform].notRun}` : `not accepted: not run on ${platform} yet`;
const rows = [];
const bar = [];
for (const [measurement, key, unit, better] of measurements) {
  for (const platform of ['android', 'ios']) {
    const found = {};
    for (const thread of ['idle', 'busy']) {
      for (const engine of ['js', 'core']) {
        const figure = data[platform]?.figures?.[`${engine}-${thread}`]?.[key];
        found[`${engine}-${thread}`] = figure?.figure;
        rows.push(
          figure?.figure !== undefined
            ? `| ${measurement} | ${platform} | ${engine} | ${thread} | ${figure.figure} | ${unit} | ${figure.all.length} | virtual-device |`
            : `| ${measurement} | ${platform} | ${engine} | ${thread} | ${data[platform]?.notRun ? reason(platform) : `not accepted: the launch gave no figure in every run (${figure ? figure.all.length : 0} of 3)`} | ${unit} | 0 | virtual-device |`
        );
      }
      const js = found[`js-${thread}`];
      const core = found[`core-${thread}`];
      let meets = 'n/a';
      let note = 'a figure is missing';
      if (js !== undefined && core !== undefined) {
        const holds = better === 'lower' ? core <= js : core >= js;
        meets = holds ? 'yes' : 'no';
        note = holds ? '' : 'the core is worse here: the report does not claim otherwise';
      }
      bar.push(`| ${measurement} | ${platform} | ${thread} | ${js ?? ''} | ${core ?? ''} | ${meets} | ${note} |`);
    }
  }
}
const middle = (list) => (list?.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : undefined);
const wrote = ['android', 'ios'].flatMap((platform) =>
  ['idle', 'busy'].flatMap((thread) =>
    ['js', 'core'].map((engine) => {
      const found = data[platform]?.figures?.[`${engine}-${thread}`]?.written;
      return found
        ? `| ${platform} | ${engine} | ${thread} | ${middle(found.all) ?? ''} | ${found.listed} | ${middle(found.calledMs) ?? ''} |`
        : `| ${platform} | ${engine} | ${thread} | not measured | | |`;
    })
  )
);
const trips = ['android', 'ios'].map((platform) => {
  const trip = data[platform]?.roundtrip;
  if (trip?.figure === undefined) {
    return `| ${platform} | ${reason(platform)} | ms | 0 | virtual-device | ${trip?.timeout ?? 2000} | n/a |`;
  }
  return `| ${platform} | ${trip.figure} | ms | ${trip.all.length} | virtual-device | ${trip.timeout} | ${trip.figure > trip.timeout / 2 ? 'yes' : 'no'} |`;
});
const when = (platform) => (data[platform]?.measured ? `measured ${data[platform].measured}` : 'not measured');
const text = `# The Rust core as the default engine: speed

The JavaScript proxy (\`js\`, the deprecated \`legacyJsProxy\`) and the Rust core (\`core\`) in the same Release build of
\`example/\`, with the JavaScript thread idle and then busy (blocked 80 ms of every 100 ms), on an Android emulator and
an iOS simulator of this Mac. Written by \`bash scripts/acceptance/rust-compare.sh <platform> only\`; the evidence of
each launch is in \`artifacts/acceptance/<run>-rust-compare-<platform>/\`. Every figure is of a virtual device and is
labelled so: it says nothing about a phone. A cell that could not be run is \`not accepted\` with the reason, never a
figure.

Android: ${when('android')}. iOS: ${when('ios')}.

## Figures

A figure is the median of 3 repetitions in one launch; each repetition empties the cache first.

| measurement | platform | engine | thread | figure | unit | runs | label |
|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## Bar

The bar is that, with the JavaScript thread idle, the core is no worse than the JavaScript proxy. The busy rows are
shown for comparison and are not a bar. Where the core is worse the answer is \`no\`; that is a result, not a failure
of the script.

| measurement | platform | thread | js proxy | core | meets the bar | note |
|---|---|---|---|---|---|---|
${bar.join('\n')}

## What each prefetch wrote

The prefetch speed is the segments written divided by the time until the last of them exists. The JavaScript proxy
caches the first segments of a video only (its \`segmentCount\`, 3 by default), the core caches every segment, so the
two rows of a pair do not write the same number of files. The last column is how long the call took to return.

| platform | engine | thread | segments written | segments listed | call returned after (ms) |
|---|---|---|---|---|---|
${wrote.join('\n')}

## Eviction round trip

From the core's \`eviction_request\` event to the \`eviction\` event it causes, read from the core's own clock, with
\`chooseVictims\` answering in the 500 ms poll of the library. Three rounds; the figure is the median of the slowest
request of each round. The core waits \`timeout\` ms for the policy; a round trip of more than half of it is named
here.

| platform | figure | unit | runs | label | timeout | more than half the timeout |
|---|---|---|---|---|---|---|
${trips.join('\n')}

## How each figure is taken

- **time to first byte**: from the app asking the proxy for a 1080p playlist that nobody has cached until the answer
  begins (\`fetch\` resolves), local test origin. A playlist, because \`reverseProxyURL\` proxies HLS playlists only. With the thread busy the answer is also seen late by JavaScript
  itself, for both engines.
- **prefetch speed**: the segments written of one video (\`ts/index.m3u8\`) divided by the seconds from asking for the
  prefetch until the last file exists: \`preCacheFor\` for the JavaScript proxy, \`prefetch\` for the core, with
  the defaults of each (the core: 1 video at a time, 4 files of it at once). The JavaScript proxy figure is taken after its
  preCacheFor call resolved and the files exist: the app counts the files that are cached (\`getCachedFileAsync\`)
  until no new one has appeared for 400 ms, and takes the time of the last one that appeared. The core figure is
  taken when its index lists the playlist and every segment.

## Limits

- Virtual devices only. A simulator shares this Mac's memory management; an emulator runs the app's code in
  translation. The figures differ from a phone's.
- The origin is local (loopback), so network time is almost nothing: the figures tell the cost of the proxies, not of
  a network.
- Three repetitions in one launch, not three launches. A difference smaller than the spread of the repetitions
  (\`only-figures.json\` of the evidence folder) is not a difference.
- Whether a launch was answered by the core is read from the core's own \`request\` and \`download\` log lines
  (none for the JavaScript proxy). On iOS the device log held no \`request\` line of the time-to-first-byte fetches
  (only \`download\` lines of the prefetch), so that those fetches were answered by the core is not confirmed there.
- The two engines do not write the same files (see "What each prefetch wrote"): a figure of segments per second
  carries the fixed cost of the playlist, which weighs more on the JavaScript proxy's few segments. It is the figure
  of what each engine does by default, not of the same work.
- Time to first byte of one engine moved between two launches of the same build by up to a factor of two (the
  JavaScript proxy on iOS, idle: 15 ms and 34 ms). Differences of a few milliseconds in that measurement are inside
  the noise of a virtual device; the busy rows are likewise a few milliseconds apart.
- Round 1 measured the core with a 20 ms poll and a download of one file at a time (158.7 segments/s on Android and
  149.3 on iOS, idle, where the JavaScript proxy then showed 294.1 and 263.2 for a call that returns early and wrote
  3 of 10 segments). Round 2 changed three things together, the poll of the core's figure (20 ms to 5 ms), the files
  of one video fetched at a time (1 to 4) and the way the JavaScript proxy's figure is taken; their effects were not
  measured apart.
- With the thread busy the core is still slower than the JavaScript proxy on iOS for prefetch speed (the \`no\`
  rows of the bar). The idle rows are the bar.
- Not measured: a real phone, the oldest supported systems, memory, and playback start time. No gain is claimed.
`;
fs.writeFileSync(`${repo}/docs/baseline/rust-only-perf.md`, text);
JS
}

# run_only: the four perf launches and the round-trip launch
run_only() {
  local engine thread busy status=0
  for engine in js core; do
    for thread in idle busy; do
      busy=0
      [ "$thread" = busy ] && busy=1
      note "perf: $engine, thread $thread"
      "run_only_$PLATFORM" "$engine-$thread" "step=perf&engine=$engine&busy=$busy" || {
        fail run RUN_FAILED "perf $engine $thread: the app did not finish (see origin-only-$engine-$thread.log)"
        status=1
      }
    done
  done
  note "eviction round trip"
  "run_only_$PLATFORM" roundtrip "step=roundtrip" || {
    fail run RUN_FAILED "round trip: the app did not finish (see origin-only-roundtrip.log)"
    status=1
  }
  only_figures "$PLATFORM" "$EVIDENCE" | tee -a "$EVIDENCE/result.txt"
  [ "${PIPESTATUS[0]}" = 0 ] || status=1
  if [ -s "$EVIDENCE/only-figures.json" ]; then
    node -e '
      const fs = require("fs");
      const [file, out] = process.argv.slice(1);
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      data.measured = new Date().toISOString().slice(0, 10);
      fs.writeFileSync(out, JSON.stringify(data, null, 2));
    ' "$EVIDENCE/only-figures.json" "$REPO/artifacts/release/only-perf-$PLATFORM.json"
    write_only_report
    note "docs/baseline/rust-only-perf.md written"
  fi
  return "$status"
}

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
