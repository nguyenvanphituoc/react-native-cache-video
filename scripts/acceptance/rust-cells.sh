#!/usr/bin/env bash
# One host app in Release with the Rust core, on a simulator or emulator: it
# plays and seeks the local test videos through the core, one cell per call.
#
#   rust-cells.sh cli-ios|expo-ios|cli-android|expo-android
#   rust-cells.sh self-test   the judgement fails when it should; no device
#
# The app drives itself (see `releaseRun` in its App.tsx) and reports to the
# test origin. A cell passes only when the origin log, the core's own log lines
# and those reports agree, the app stays alive, the video moves and the log has
# no crash, JavaScript error or blocked loopback request. SEEN and NOT SEEN
# lines are observations beside play and seek; they do not decide the cell.
#
# RNCV_RUN_CORE=0 runs a cell with the option off. It must end in FAIL.
#
# The test origin is on 127.0.0.1, which the shipped core refuses, so the cell
# builds a check core with the loopback allowance (RNCV_LOCAL_ORIGINS=1). The
# Android Release build has minification on: the shrinker must leave the core
# working (example/ through its own build file, example-expo/ through the
# Gradle property set below).
#
# Run one cell at a time. Evidence: artifacts/acceptance/<run id>/.
# Exit 0: the cell holds. Exit 1: it does not. Exit 2: it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

NAME="${1:-}"
case "$NAME" in
  cli-ios) APP=example PLATFORM=ios ;;
  expo-ios) APP=example-expo PLATFORM=ios ;;
  cli-android) APP=example PLATFORM=android ;;
  expo-android) APP=example-expo PLATFORM=android ;;
  self-test) ;;
  *) die "usage: rust-cells.sh cli-ios|expo-ios|cli-android|expo-android|self-test" ;;
esac

CELL="rust-$NAME"
EVIDENCE="$REPO/artifacts/acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

CORE="${RNCV_RUN_CORE:-1}"
# longest wait for the app to finish its run, in seconds
RUN_LIMIT=270
# the sources whose screen is checked
SHOWN="master mpegts fmp4 byterange"

ORIGIN_PID=""
ADB_SERIAL=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  if [ -n "$ADB_SERIAL" ]; then
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8898 >/dev/null 2>&1
  fi
  restore_core
}
trap cleanup EXIT
trap 'exit 1' INT TERM

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

# --- the judgement --------------------------------------------------------------

# judge <folder holding origin.log and core.log> — exit 1 on any FAIL line
judge() {
  node - "$1" "$CELL" <<'JS'
const [folder, cell] = process.argv.slice(2);
const fs = require('fs');
const read = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8').split('\n');
  } catch {
    return [];
  }
};
const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const origin = read('origin.log').map(parse).filter(Boolean);
const coreLines = read('core.log').filter((line) => line.includes('APPLOG '));
const core = coreLines
  .map((line) => parse(line.slice(line.indexOf('APPLOG ') + 7)))
  .filter(Boolean);

let failures = 0;
const say = (verdict, text) => console.log(`${verdict} ${cell} ${text}`);
const check = (name, problems) => {
  if (problems.length) {
    failures += 1;
    say('FAIL', `${name}: ${problems.join('; ')}`);
  } else {
    say('PASS', name);
  }
};
const observe = (name, held) => say(held ? 'SEEN' : 'NOT SEEN', name);

const reportAt = (step, source) =>
  origin.findIndex(
    (line) =>
      line.report?.step === step &&
      (source === undefined || line.report.source === source)
  );
const report = (step, source) => origin[reportAt(step, source)]?.report;
const requests = (from, to) =>
  from < 0 || to < 0
    ? []
    : origin
        .slice(from, to)
        .filter((line) => line.method && !line.report && line.path !== '/__mode');
// what the origin was asked between the report before and this play's end
const during = (source) => {
  const end = reportAt('played', source);
  let from = end - 1;
  while (from > 0 && !['played', 'start', 'prefetched', 'removed', 'cleared-again'].includes(origin[from].report?.step)) {
    from -= 1;
  }
  return requests(from, end);
};
const asked = (lines, path) => lines.some((line) => line.path === path);

const start = report('start');
const port = start?.port;
check('the app ran with the option on and its server ready', [
  ...(start ? [] : ['the app reported no start']),
  ...(start && start.core !== '1' ? ['the option was off'] : []),
  ...(start && start.state !== 'ready' ? [`server state ${start.state}`] : []),
]);

const wanted = {
  master: ['/master.m3u8', '/ts/index.m3u8', '/ts/seg000.ts'],
  mpegts: ['/ts/index.m3u8'],
  fmp4: ['/fmp4/index.m3u8', '/fmp4/init.mp4', '/fmp4/seg000.m4s'],
  byterange: ['/byterange/index.m3u8', '/byterange/media.ts'],
};
for (const [source, paths] of Object.entries(wanted)) {
  const played = report('played', source);
  const problems = [];
  if (!played) {
    problems.push('no result');
  } else {
    if (played.ok !== '1') {
      problems.push(`stopped at ${played.at}s, seek ${played.seek} ${played.error}`);
    }
    if (
      !played.address.startsWith(`http://127.0.0.1:${port}`) ||
      !played.address.includes('__hls_origin_url=')
    ) {
      problems.push(`the player was not given the proxy: ${played.address}`);
    }
  }
  const lines = during(source);
  const missing = paths.filter((path) => !asked(lines, path));
  if (missing.length) {
    problems.push(`the origin was not asked for ${missing.join(' ')}`);
  }
  if (source === 'byterange' && !lines.some((line) => line.path === '/byterange/media.ts' && line.range)) {
    problems.push('no range request reached the origin');
  }
  check(`${source} played and seeked through the proxy`, problems);
}

const served = core.filter(
  (line) => line.event === 'request' && line.status >= 200 && line.status < 300
);
const files = ['master.m3u8', 'index.m3u8', 'seg000.ts', 'init.mp4', 'seg000.m4s', 'media.ts'];
check('the core served them (its own log)', [
  ...(core.some((line) => line.event === 'server_started' && String(line.port) === port)
    ? []
    : [`no server_started line for port ${port}`]),
  ...files
    .filter((file) => !served.some((line) => line.resource === `127.0.0.1/${file}`))
    .map((file) => `no served request for ${file}`),
]);

const done = report('done');
check('no request reached the JavaScript proxy', [
  ...(done ? [] : ['the app did not finish its run']),
  ...(done && done.jsRequests !== '0' ? [`${done.jsRequests} requests reached JavaScript`] : []),
]);

const counts = {};
for (const line of requests(reportAt('start'), reportAt('cleared'))) {
  if (/\.(ts|m4s|mp4)$/.test(line.path)) {
    const key = `${line.path} ${line.range ?? ''}`.trim();
    counts[key] = (counts[key] ?? 0) + 1;
  }
}
check('each media file was fetched once before the cache was cleared', [
  ...(Object.keys(counts).length ? [] : ['no media request at all']),
  ...Object.entries(counts)
    .filter(([, count]) => count > 1)
    .map(([key, count]) => `${key} asked ${count} times`),
]);

check('the core logged no full address and no query', [
  ...(coreLines.length ? [] : ['no core log line']),
  ...coreLines.filter((line) => /:\/\/|\?/.test(line.slice(line.indexOf('APPLOG ')))).slice(0, 3),
]);

const bad = report('certificate', 'bad-certificate');
check('the self-signed origin was refused', [
  ...(bad?.status === '502' && bad.reason === 'rncv-core: origin certificate refused'
    ? []
    : [`answer ${bad?.status ?? 'missing'} ${bad?.reason ?? ''}`]),
]);
const good = report('certificate', 'public');
if (good?.status === '200') {
  say('PASS', 'the public HTTPS stream was accepted');
} else if (!good || good.reason === 'rncv-core: origin unreachable') {
  say('NOT RUN', 'public HTTPS stream: not reached, nothing says its certificate was accepted');
} else {
  failures += 1;
  say('FAIL', `public HTTPS stream: ${good.status} ${good.reason}`);
}

const ok = (source) => report('played', source)?.ok === '1';
const statuses = (source) => (report('played', source)?.statuses ?? '').split(',');
const prefetch = requests(reportAt('cleared'), reportAt('prefetched'));
const afterPrefetch = during('after-prefetch');
const first = ['/ts/seg000.ts', '/ts/seg001.ts', '/ts/seg002.ts'];
observe('cache status MISS reached the app', Object.keys(wanted).some((s) => statuses(s).includes('MISS')));
observe(
  'prefetch fetched the first three segments and playing did not ask for them again',
  ok('after-prefetch') &&
    first.every((path) => asked(prefetch, path) && !asked(afterPrefetch, path)) &&
    asked(afterPrefetch, '/ts/seg003.ts')
);
observe('after remove the video was fetched again', ok('after-remove') && asked(during('after-remove'), '/ts/seg000.ts'));
observe('after clear the video was fetched again', ok('after-clear') && asked(during('after-clear'), '/ts/seg000.ts'));
observe(
  'with the origin cutting every connection the video played from disk, status STALE-FALLBACK',
  ok('offline') &&
    statuses('offline').includes('STALE-FALLBACK') &&
    during('offline').every((line) => line.mode === 'stopped')
);
observe(
  'a pre-cached MP4 played and seeked from its file',
  ok('mp4') && !report('played', 'mp4').address.startsWith('http')
);

process.exit(failures ? 1 : 0);
JS
}

# --- self-test ------------------------------------------------------------------

# fabricate <folder> <good|javascript|not-reached|option-off|unfinished|js-request>
fabricate() {
  mkdir -p "$1"
  node - "$1" "$2" <<'JS'
const [folder, kind] = process.argv.slice(2);
const fs = require('fs');
const origin = [];
const report = (values) => origin.push({ method: 'GET', path: '/rncv/report', report: values });
const get = (path, range) => origin.push({ method: 'GET', path, range, mode: 'normal' });
const proxied = 'http://127.0.0.1:50000/index.m3u8?__hls_origin_url=x';
const reached = kind !== 'not-reached';
const throughCore = reached && kind !== 'javascript';
report({ step: 'start', core: kind === 'option-off' ? '0' : '1', state: 'ready', port: '50000' });
for (const [source, paths] of [
  ['master', ['/master.m3u8', '/ts/index.m3u8', '/ts/seg000.ts']],
  ['mpegts', ['/ts/index.m3u8']],
  ['fmp4', ['/fmp4/index.m3u8', '/fmp4/init.mp4', '/fmp4/seg000.m4s']],
  ['byterange', ['/byterange/index.m3u8']],
]) {
  paths.forEach((path) => get(path));
  if (source === 'byterange') get('/byterange/media.ts', 'bytes=0-9');
  report({
    step: 'played', source, ok: '1', seek: '1', at: '15', error: '', statuses: 'MISS',
    address: reached ? proxied : 'http://127.0.0.1:8899/master.m3u8',
  });
}
report({ step: 'cleared' });
report({ step: 'certificate', source: 'public', status: '200', reason: '' });
report({ step: 'certificate', source: 'bad-certificate', status: '502', reason: 'rncv-core: origin certificate refused' });
if (kind !== 'unfinished') {
  report({ step: 'done', jsRequests: kind === 'javascript' ? '12' : kind === 'js-request' ? '1' : '0' });
}
const core = ['APPLOG {"event":"server_started","port":50000}'];
for (const file of ['master.m3u8', 'index.m3u8', 'seg000.ts', 'init.mp4', 'seg000.m4s', 'media.ts']) {
  core.push(`APPLOG {"event":"request","status":200,"resource":"127.0.0.1/${file}"}`);
}
fs.writeFileSync(`${folder}/origin.log`, origin.map((line) => JSON.stringify(line)).join('\n'));
fs.writeFileSync(`${folder}/core.log`, throughCore ? core.join('\n') : '');
JS
}

# expect <name> <kind> <pass|fail> [text a FAIL line must hold]
expect() {
  local output status=0 got=pass folder="$EVIDENCE/$2"
  fabricate "$folder" "$2"
  output="$(judge "$folder")" || status=$?
  printf '== %s (exit %s)\n%s\n' "$1" "$status" "$output" >>"$EVIDENCE/self-test.txt"
  [ "$status" = 0 ] || got=fail
  if [ "$got" != "$3" ]; then
    fail self-test WRONG_EXIT "$1: expected to $3, exit $status"
  elif [ -n "${4:-}" ] && ! grep '^FAIL' <<<"$output" | grep -qF "$4"; then
    fail self-test WRONG_REASON "$1: no FAIL line says '$4'"
  else
    pass "self-test: $1"
  fi
}

if [ "$NAME" = self-test ]; then
  expect "a run through the core is accepted" good pass
  expect "the JavaScript proxy served" javascript fail "requests reached JavaScript"
  expect "the JavaScript proxy served, no core log" javascript fail "no served request"
  expect "one request reached JavaScript" js-request fail "1 requests reached JavaScript"
  expect "the proxy was not reached" not-reached fail "the player was not given the proxy"
  expect "the option was off" option-off fail "the option was off"
  expect "the app did not finish" unfinished fail "did not finish"
  [ "$FAILURES" = 0 ]
  exit
fi

# --- build ----------------------------------------------------------------------

start_origin() {
  bash "$REPO/scripts/origin/fixtures.sh" >"$EVIDENCE/fixtures.log" 2>&1 ||
    not_run "the test fixtures could not be made (see fixtures.log)"
  node "$REPO/scripts/origin/server.mjs" --log "$EVIDENCE/origin.log" >"$EVIDENCE/origin.out" 2>&1 &
  ORIGIN_PID=$!
  local waited=0
  until grep -q '"listening"' "$EVIDENCE/origin.log" 2>/dev/null; do
    if ! kill -0 "$ORIGIN_PID" 2>/dev/null || [ "$waited" -ge 20 ]; then
      ORIGIN_PID=""
      not_run "the test origin did not start (are ports 8898 and 8899 free?)"
    fi
    sleep 0.5
    waited=$((waited + 1))
  done
}

# observe_run <screenshot command taking the PNG path>
observe_run() {
  local limit=$((SECONDS + RUN_LIMIT)) taken="" source
  while [ "$SECONDS" -lt "$limit" ]; do
    for source in $SHOWN; do
      case " $taken " in *" $source "*) continue ;; esac
      grep -q "\"step\":\"playing\",\"source\":\"$source\"" "$EVIDENCE/origin.log" || continue
      "$1" "$EVIDENCE/$source-1.png"
      sleep 2
      "$1" "$EVIDENCE/$source-2.png"
      taken="$taken $source"
    done
    grep -qE '"step":"(done|failed)"' "$EVIDENCE/origin.log" && return 0
    sleep 1
  done
  note "the app did not finish within ${RUN_LIMIT}s"
}

check_screens() {
  local source
  for source in $SHOWN; do
    check_frames "$EVIDENCE/$source-1.png" "$EVIDENCE/$source-2.png"
  done
}

LOOPBACK_PATTERN='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|CleartextNotPermitted|Failed to connect to (localhost)?/127\.0\.0\.1|ECONNREFUSED|App Transport Security (policy|has blocked)|NSURLErrorDomain Code=-10(04|22)|Code=-1022|Connection refused'
ANDROID_JS_PATTERN=' E ReactNativeJS|JavascriptException|Unhandled JS Exception'
IOS_JS_PATTERN='Unhandled JS Exception|Unhandled promise rejection|RCTFatal|Invariant Violation|\[javascript\].*(TypeError|ReferenceError)'

# check_log <file> <pattern> <check> <CODE> <what a match means>
check_log() {
  local hits
  hits=$(grep -E "$2" "$1" | head -5)
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits" | cut -c1-300
    fail "$3" "$4" "$5 (see $(basename "$1"))"
  else
    pass "$3: no match in $(basename "$1")"
  fi
}

check_cached() {
  local media
  media=$(grep -cE '\.(ts|m4s|mp4)$' "$EVIDENCE/app-files.txt")
  if [ "$media" -gt 0 ]; then
    pass "cache: $media media files in the app's folders (app-files.txt)"
  else
    fail cache NOTHING_CACHED "no media file is in the app's folders"
  fi
}

# --- iOS ------------------------------------------------------------------------

run_ios() {
  local udid product bundle exe pid since container crashes
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for iOS does not build (see rust-build.log)"
  # a booted iPhone, else the first one this machine has
  udid="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  udid="$(RNCV_IOS_UDID="$udid" ios_device)" || not_run "no iOS simulator could be booted"
  if [ "$APP" = example-expo ]; then
    expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  fi
  ios_app_build "$APP" iphonesimulator with "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the iOS Release build of $APP failed (see build.log)"
  product="$(ios_app_product "$APP" iphonesimulator with)"
  bundle="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  exe="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  [ -f "$product/main.jsbundle" ] && grep -qaF 'rncv-core:' "$product/$exe" ||
    die build BUILD_FAILED "the app has no JavaScript bundle or does not hold the core"
  pass "build: Release $exe.app with the core"

  start_origin
  xcrun simctl uninstall "$udid" "$bundle" >/dev/null 2>&1
  xcrun simctl install "$udid" "$product" || die launch APP_NOT_ALIVE "install failed"
  touch "$EVIDENCE/.launched"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  pid="$(xcrun simctl launch "$udid" "$bundle" -RNCV_RUN 1 -RNCV_CORE "$CORE" | awk -F': ' '{print $2}')"
  [ -n "$pid" ] || die launch APP_NOT_ALIVE "launch returned no process id"
  note "launched $bundle (pid $pid), observing"
  ios_shot() { xcrun simctl io "$udid" screenshot "$1" >/dev/null 2>&1; }
  observe_run ios_shot

  if kill -0 "$pid" 2>/dev/null; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process $pid is gone"
  fi
  container="$(xcrun simctl get_app_container "$udid" "$bundle" data)"
  (cd "$container" && find Library Documents tmp -type f 2>/dev/null) >"$EVIDENCE/app-files.txt"
  xcrun simctl spawn "$udid" log show --start "$since" --style compact --info \
    --predicate "process == \"$exe\"" >"$EVIDENCE/device.log" 2>/dev/null
  xcrun simctl terminate "$udid" "$bundle" >/dev/null 2>&1
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"

  check_screens
  check_cached
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$exe*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ]; then
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$IOS_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- Android --------------------------------------------------------------------

run_android() {
  local droid="$REPO/$APP/android" apk serial package pid now properties
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for Android does not build (see rust-build.log)"
  if [ "$APP" = example-expo ]; then
    expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
  fi
  if [ "$APP" = example-expo ]; then
    # a generated project: minification is its Gradle property
    properties="$droid/gradle.properties"
    grep -q '^android.enableMinifyInReleaseBuilds=' "$properties" ||
      printf '\nandroid.enableMinifyInReleaseBuilds=true\n' >>"$properties"
    sed -i '' 's/^android.enableMinifyInReleaseBuilds=.*/android.enableMinifyInReleaseBuilds=true/' "$properties"
  fi
  rm -f "$droid/app/build/outputs/mapping/release/mapping.txt"
  android_app_build "$APP" arm64-v8a "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the Android Release build of $APP failed (see build.log)"
  # minification on: R8 writes the map of the names it changed
  [ -s "$droid/app/build/outputs/mapping/release/mapping.txt" ] ||
    die build NOT_MINIFIED "the Release build of $APP was not minified (no mapping.txt)"
  pass "build: minification is on (mapping.txt)"
  # not `grep -q`: it closes the pipe early, and pipefail then reports unzip
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    die build BUILD_FAILED "the APK does not hold the core"
  pass "build: Release app-release.apk with the core"
  package="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"

  serial="$(android_device | tail -1)"
  [ -n "$serial" ] || not_run "no Android emulator could be booted"
  local adb=("$ADB" -s "$serial")

  start_origin
  ADB_SERIAL="$serial"
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${adb[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${adb[@]}" uninstall "$package" >/dev/null 2>&1
  "${adb[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  # root only to list the cache folder of a non-debuggable app
  "${adb[@]}" root >/dev/null 2>&1
  "${adb[@]}" wait-for-device
  # restarting adbd as root drops the reversed ports
  "${adb[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${adb[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${adb[@]}" shell input keyevent KEYCODE_WAKEUP
  "${adb[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${adb[@]}" logcat -G 8M >/dev/null 2>&1
  "${adb[@]}" logcat -c
  "${adb[@]}" shell "am start -W -n $package/.MainActivity -a android.intent.action.VIEW -d 'rncv://run?core=$CORE'" \
    >"$EVIDENCE/launch.log" 2>&1
  pid="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  note "launched $package (pid ${pid:-none}), observing"
  android_shot() { "${adb[@]}" exec-out screencap -p >"$1"; }
  observe_run android_shot

  now="$("${adb[@]}" shell pidof "$package" | tr -d '\r')"
  if [ -n "$pid" ] && [ "$now" = "$pid" ]; then
    pass "alive: pid $pid still running at the end of the run"
  else
    fail alive APP_NOT_ALIVE "process was '${pid:-none}' at launch and '${now:-none}' now"
  fi
  "${adb[@]}" shell "find /data/data/$package/cache /data/data/$package/files -type f" 2>/dev/null |
    tr -d '\r' >"$EVIDENCE/app-files.txt"
  "${adb[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  "${adb[@]}" logcat -d -v threadtime ${pid:+--pid="$pid"} >"$EVIDENCE/device.log"
  "${adb[@]}" shell am force-stop "$package"
  grep -F 'APPLOG ' "$EVIDENCE/device.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"

  check_screens
  check_cached
  [ "$(wc -l <"$EVIDENCE/device.log")" -gt 10 ] ||
    fail log APP_NOT_ALIVE "the device log is empty, so it proves nothing"
  check_log "$EVIDENCE/logcat-all.log" "Process: $package|ANR in $package|>>> $package <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/device.log" "$ANDROID_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- run ------------------------------------------------------------------------

restore_core
"run_$PLATFORM"

judge "$EVIDENCE" | tee -a "$EVIDENCE/result.txt"
[ "${PIPESTATUS[0]}" = 0 ] || FAILURES=$((FAILURES + 1))

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $CELL: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
