#!/usr/bin/env bash
# The cache index of the Rust core in a Release host app, on a simulator or an
# emulator: the three things the index is for, one cell per call.
#
#   rust-index.sh cli-android|expo-android|ios|self-test
#
#   cli-android   example/ on an Android emulator
#   expo-android  example-expo/ on an Android emulator
#   ios           example/ and then example-expo/ on an iOS simulator
#   self-test     the judgement fails when it should; no device
#
# Each cell runs in the index mode (`rustPlayback` on, no `urlKeyExtractor`, the
# built-in `LFUPolicy`) and observes:
#
#   (b) an upgrade  the default proxy (option off) caches videos with the
#                   JavaScript registry; the option is turned on; the same videos
#                   play with the origin cut and not one media file asked for
#                   again; the old registry file is byte for byte as it was.
#   (c) the limit   with a size limit (`LFUSizePolicy`, 8 MB) that the cached
#                   videos fit in, a new video is played from a slow origin and
#                   the JavaScript thread is blocked for 40 s (the app reports
#                   nothing in that time); the new video grows the cache past
#                   the limit, an older video is evicted, and the cached files
#                   are within the limit while the thread is blocked.
#   (a) a kill      a slow download is in flight (a `.core.part` file is on disk)
#                   when the app's process is killed with `kill -9`, not asked
#                   to stop; after the next start the index lists exactly the
#                   files on disk and no part file is left.
#
# A cell passes only when the origin's log, the app's own reports and the files
# in the app's cache folder agree. Evidence: artifacts/acceptance/<run id>/.
#
# RNCV_RUN_CORE=0 runs the cell with the option off, RNCV_EXTRACTOR=1 with a
# `urlKeyExtractor`. Each must end in FAIL.
#
# The test origin is on 127.0.0.1, which the shipped core refuses, so the cell
# builds a check core with the loopback allowance (RNCV_LOCAL_ORIGINS=1), and
# builds the shipped core again when it ends (RNCV_KEEP_CHECK_CORE=1 keeps it).
# The emulator or simulator this script starts is shut down when it ends.
#
# Run one cell at a time. Exit 0: the cell holds. Exit 1: it does not. Exit 2:
# it could not be run.
set -uo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
. "$REPO/scripts/rust/env.sh"

NAME="${1:-}"
case "$NAME" in
  cli-android) CELLS="example:android" ;;
  expo-android) CELLS="example-expo:android" ;;
  ios) CELLS="example:ios example-expo:ios" ;;
  self-test) CELLS="" ;;
  *) die "usage: rust-index.sh cli-android|expo-android|ios|self-test" ;;
esac

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
CELL="rust-index-$NAME"
EVIDENCE="$REPO/artifacts/acceptance/$STAMP-$CELL"
mkdir -p "$EVIDENCE"
export RNCV_ANDROID_AVD="${RNCV_ANDROID_AVD:-RNCV_Root_API_36}"
. "$REPO/scripts/acceptance/lib.sh"
note "evidence in ${EVIDENCE#"$REPO"/}"

CORE="${RNCV_RUN_CORE:-1}"
EXTRACTOR="${RNCV_EXTRACTOR:-0}"
# the size limit of the limit step, in MB (the three cached videos are about
# 7 MB, the new one 2.3 MB); the other steps leave room for everything
LIMIT=8
ROOM=20
ORIGIN_URL="http://127.0.0.1:8899"

ORIGIN_PID=""
ADB_SERIAL=""
STARTED_EMULATOR=""
STARTED_SIMULATOR=""
IOS_UDID=""
BUILT_CHECK_CORE=""
cleanup() {
  [ -z "$ORIGIN_PID" ] || kill "$ORIGIN_PID" 2>/dev/null
  if [ -n "$ADB_SERIAL" ]; then
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8899 >/dev/null 2>&1
    "$ADB" -s "$ADB_SERIAL" reverse --remove tcp:8898 >/dev/null 2>&1
    # only the emulator this script started is shut down again
    [ -z "$STARTED_EMULATOR" ] || "$ADB" -s "$ADB_SERIAL" emu kill >/dev/null 2>&1
  fi
  [ -z "$STARTED_SIMULATOR" ] || xcrun simctl shutdown "$IOS_UDID" >/dev/null 2>&1
  restore_core
  # what stays in rust/dist is the core that is shipped, not the check core
  if [ -n "$BUILT_CHECK_CORE" ] && [ "${RNCV_KEEP_CHECK_CORE:-0}" != 1 ]; then
    local platform
    for platform in $BUILT_CHECK_CORE; do
      bash "$REPO/scripts/rust/build.sh" "$platform" >"$EVIDENCE/rust-build-shipped-$platform.log" 2>&1 ||
        echo "the shipped core for $platform was not rebuilt (see rust-build-shipped-$platform.log)" >&2
    done
  fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM

not_run() {
  echo "NOT RUN $CELL $*" | tee -a "$EVIDENCE/result.txt"
  exit 2
}

# --- the judgement --------------------------------------------------------------

# judge <folder holding origin.log and the snap-* files> — exit 1 on any FAIL line
judge() {
  node - "$1" "$CELL" "$LIMIT" <<'JS'
const [folder, cell, limitText] = process.argv.slice(2);
const limit = Number(limitText);
const fs = require('fs');
const text = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8');
  } catch {
    return undefined;
  }
};
const parse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};
const origin = (text('origin.log') ?? '').split('\n').filter(Boolean).map(parse).filter(Boolean);
const events = origin
  .map((line, at) => (line.report ? { ...line.report, pos: at } : undefined))
  .filter(Boolean);
const rep = (step, run) => events.find((e) => e.step === step && (run === undefined || e.run === run));
const reps = (step, run) => events.filter((e) => e.step === step && (run === undefined || e.run === run));
const mark = (label) => events.find((e) => e.step === 'mark' && e.label === label);
// what the origin was asked after one event and before another
const requestsBetween = (from, to) =>
  from && to
    ? origin.slice(from.pos + 1, to.pos).filter((l) => l.method && !l.report && l.path !== '/__mode')
    : [];

const PREFIX = 'react-native-cache-video-';
const snap = (label) => {
  const files = text(`snap-${label}.files`);
  if (files === undefined) {
    return undefined;
  }
  const list = files
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(' ');
      const path = line.slice(at + 1);
      return { size: Number(line.slice(0, at)), path, name: path.slice(path.lastIndexOf('/') + 1) };
    });
  const index = text(`snap-${label}.index`);
  return {
    list,
    registry: (text(`snap-${label}.registry`) ?? 'absent').trim(),
    index: index === undefined ? undefined : (parse(index) ?? null),
    disk: list.filter((f) => f.name.startsWith(PREFIX) && !f.name.endsWith('.core.part')).map((f) => f.name),
    parts: list.filter((f) => f.name.endsWith('.core.part')).map((f) => f.name),
  };
};
const listed = (s) => (s?.index?.entries ?? []).flatMap((entry) => entry.files.map((file) => file.name));

let failures = 0;
const say = (verdict, line) => console.log(`${verdict} ${cell} ${line}`);
const check = (name, problems) => {
  if (problems.length) {
    failures += 1;
    say('FAIL', `${name}: ${problems.join('; ')}`);
  } else {
    say('PASS', name);
  }
};

// every step started, in the mode it was asked for, in the index mode when it
// has to be
const started = (run, { index }) => {
  const start = rep('ix-start', run);
  if (!start) {
    return [`the ${run} run reported no start`];
  }
  const problems = [];
  if (start.state !== 'ready') problems.push(`server state ${start.state}`);
  if (index) {
    if (start.core !== '1') problems.push('the option (rustPlayback) was off');
    if (start.extractor !== '0') problems.push('a urlKeyExtractor was set');
    if (start.mode !== 'core-index') {
      problems.push(`the cache owner was '${start.mode}' ${start.reason ?? ''}, not core-index`.trim());
    }
    if (!['lfu', 'lfusize', 'free'].includes(start.policy)) {
      problems.push(`the policy was ${start.policy}, not a built-in one (lfu, lfusize, free)`);
    }
  } else {
    if (start.core !== '0') problems.push('the default proxy run had the option on');
    if (start.mode === 'core-index') problems.push('the default proxy run was in the index mode');
  }
  return problems;
};
const played = (run, sources) =>
  sources.flatMap((source) => {
    const found = reps('ix-played', run).find((e) => e.source === source);
    return !found ? [`${source} was not played`] : found.ok !== '1' ? [`${source} stopped at ${found.at}s ${found.error}`] : [];
  });
const failed = events.filter((e) => e.step === 'ix-failed');
check('no step of the app failed', failed.map((e) => e.error));

// (b) the upgrade ---------------------------------------------------------------
const seeded = snap('seeded');
check('the default proxy cached the videos with the JavaScript registry', [
  ...started('seed', { index: false }),
  ...played('seed', ['mpegts', 'byterange', 'mp4']),
  ...(rep('ix-done', 'seed') ? [] : ['the seed run did not finish']),
  ...(!seeded ? ['no snapshot of the seeded cache'] : []),
  ...(seeded && seeded.registry === 'absent' ? ['the registry file was not written'] : []),
  ...(seeded && seeded.disk.length === 0 ? ['no cached file'] : []),
  ...(seeded && seeded.index !== undefined ? ['an index file exists before the option was turned on'] : []),
]);

const upgraded = snap('upgraded');
const mediaAsked = requestsBetween(mark('upgrade-begin'), mark('upgrade-end')).filter((l) =>
  /\.(ts|m4s|mp4)$/.test(l.path)
);
check('the option on: the videos play with the origin cut and nothing is downloaded again', [
  ...started('upgrade', { index: true }),
  ...played('upgrade', ['mpegts', 'byterange', 'mp4']),
  ...(rep('ix-done', 'upgrade') ? [] : ['the upgrade run did not finish']),
  ...(mark('upgrade-begin') && mark('upgrade-end') ? [] : ['no marks round the upgrade run']),
  ...mediaAsked.slice(0, 3).map((l) => `the origin was asked for ${l.path}`),
]);
check('the index holds every file the registry run cached, and the old file is as it was', [
  ...(!upgraded ? ['no snapshot after the upgrade'] : []),
  ...(upgraded && !upgraded.index ? ['no index file after the upgrade'] : []),
  ...(upgraded && seeded
    ? seeded.disk
        .filter((name) => !listed(upgraded).includes(name))
        .slice(0, 3)
        .map((name) => `${name} is not in the index`)
    : []),
  ...(upgraded && seeded && upgraded.registry !== seeded.registry
    ? [`the registry file changed (${seeded.registry.slice(0, 8)} -> ${upgraded.registry.slice(0, 8)})`]
    : []),
]);

// (c) the limit with JavaScript blocked ----------------------------------------
const during = snap('limit-during');
const blocking = rep('ix-blocking', 'limit');
const unblocked = rep('ix-unblocked', 'limit');
const duringMark = mark('limit-during');
const silent = events.filter(
  (e) => blocking && unblocked && e.pos > blocking.pos && e.pos < unblocked.pos && e.step !== 'mark'
);
const before = snap('limit-before');
const limitBytes = limit * 1024 * 1024;
const bytesOf = (s) => s.list.filter((f) => s.disk.includes(f.name)).reduce((sum, f) => sum + f.size, 0);
// what the origin sent for the new video after the snapshot before
const sent = (() => {
  const from = mark('limit-before');
  return from && blocking
    ? origin
        .slice(from.pos + 1)
        .filter((l) => l.path?.startsWith('/fmp4/') && l.status === 200)
        .reduce((sum, l) => sum + (l.bytes ?? 0), 0)
    : 0;
})();
check('with JavaScript blocked a video grows the cache and the folder stays within the limit', [
  ...started('limit', { index: true }),
  ...(rep('ix-start', 'limit')?.policy === 'lfusize' ? [] : ['the limit run did not use the size limit (lfusize)']),
  ...(blocking && duringMark && unblocked && blocking.pos < duringMark.pos && duringMark.pos < unblocked.pos
    ? []
    : ['the snapshot was not taken between the app saying it blocks and it saying it is back']),
  ...silent.map((e) => `the app reported '${e.step}' while it was blocked`),
  ...(requestsBetween(blocking, duringMark).some((l) => l.path.startsWith('/fmp4/'))
    ? []
    : ['the core did not fetch the new video while JavaScript was blocked']),
  ...(!during || !during.index ? ['no index in the snapshot taken while blocked'] : []),
  ...(during && bytesOf(during) > limitBytes
    ? [`${bytesOf(during)} bytes of cached files while blocked, the limit is ${limit} MB (${limitBytes} bytes)`]
    : []),
  ...(during?.index && during.index.entries.length === 0 ? ['the index is empty'] : []),
  ...(before && bytesOf(before) > limitBytes ? [`the cache was over the limit before (${bytesOf(before)} bytes)`] : []),
  ...(before && sent > 0 && bytesOf(before) + sent <= limitBytes
    ? [`${bytesOf(before)} bytes cached and ${sent} bytes of the new video fit in the limit, so nothing had to be evicted`]
    : []),
  ...(sent === 0 ? ['the origin sent no byte of the new video'] : []),
  ...(during?.index
    ? during.disk.filter((name) => !listed(during).includes(name)).slice(0, 3).map((name) => `${name} is on disk and not in the index`)
    : []),
  ...(during?.index
    ? listed(during).filter((name) => !during.disk.includes(name)).slice(0, 3).map((name) => `${name} is in the index and not on disk`)
    : []),
  ...(before && during && before.disk.some((name) => !during.disk.includes(name))
    ? []
    : ['no file of an earlier video was removed']),
]);

// (a) the kill --------------------------------------------------------------
const killed = snap('killed');
const restarted = snap('restarted');
const killNote = text('kill.txt') ?? '';
check('the process was killed while a download was in flight', [
  ...started('kill', { index: true }),
  ...(rep('ix-downloading', 'kill') ? [] : ['the app did not report a download']),
  ...(rep('ix-done', 'kill') ? ['the app finished by itself, it was not killed'] : []),
  ...(/^killed \d+ gone$/m.test(killNote) ? [] : [`kill.txt does not say the process was killed and gone: '${killNote.trim()}'`]),
  ...(killed && killed.parts.length > 0 ? [] : ['no .core.part file at the kill: nothing was in flight']),
  ...(origin.some((l) => l.path?.startsWith('/hd/seg')) ? [] : ['the origin saw no segment request']),
]);
check('after the kill the next start: the index matches the files on disk', [
  ...started('verify', { index: true }),
  ...(!restarted ? ['no snapshot after the restart'] : []),
  ...(restarted && !restarted.index ? ['no readable index file after the restart'] : []),
  ...(restarted?.parts.length ? [`part files left: ${restarted.parts.join(' ')}`] : []),
  ...(restarted?.index
    ? restarted.disk.filter((name) => !listed(restarted).includes(name)).slice(0, 3).map((name) => `${name} is on disk and not in the index`)
    : []),
  ...(restarted?.index
    ? listed(restarted).filter((name) => !restarted.disk.includes(name)).slice(0, 3).map((name) => `${name} is in the index and not on disk`)
    : []),
  ...(restarted?.index && restarted.index.entries.some((e) => e.files.length === 0) ? ['an entry lists no file'] : []),
]);

process.exit(failures ? 1 : 0);
JS
}

# --- self-test ------------------------------------------------------------------

# fabricate <folder> <kind>
fabricate() {
  mkdir -p "$1"
  node - "$1" "$2" <<'JS'
const [folder, kind] = process.argv.slice(2);
const fs = require('fs');
const origin = [];
const report = (values) => origin.push({ method: 'GET', path: '/rncv/report', report: values });
const mark = (label) => report({ step: 'mark', label });
const get = (path, bytes = 100) => origin.push({ method: 'GET', path, status: 200, bytes, mode: 'normal' });
const P = 'react-native-cache-video-';
const start = (run, extra = {}) =>
  report({
    step: 'ix-start', run, core: '1', extractor: '0', policy: 'lfu', limit: '20',
    state: 'ready', port: '50000', mode: 'core-index', reason: '', ...extra,
  });
const played = (run, ok = '1') =>
  ['mpegts', 'byterange', 'mp4'].forEach((source) => report({ step: 'ix-played', run, source, ok, at: '15.0', seek: '1', error: '' }));
const entry = (key, names) => ({ key, files: names.map((name) => ({ name, bytes: 10 })) });
const snapshot = (label, { names, parts = [], entries, registry = 'a'.repeat(64), size = 10 }) => {
  const dir = '/data/data/app/cache';
  const lines = [...names, ...parts].map((name) => `${size} ${dir}/${name}`);
  lines.push(`5 ${dir}/react-native-cache-video`, `5 ${dir}/other.txt`);
  fs.writeFileSync(`${folder}/snap-${label}.files`, lines.join('\n'));
  fs.writeFileSync(`${folder}/snap-${label}.registry`, registry);
  if (entries) fs.writeFileSync(`${folder}/snap-${label}.index`, JSON.stringify({ version: 1, migrated: true, entries, counts: [] }));
};

const three = [P + 'a.m3u8', P + 'a-1.ts', P + 'b.m3u8', P + 'c.mp4'];
// seed: the default proxy
start('seed', { core: '0', mode: kind === 'seed-index' ? 'core-index' : 'none' });
played('seed');
report({ step: 'ix-done', run: 'seed' });
snapshot('seeded', { names: three });

// upgrade: the option on, the origin cut
mark('upgrade-begin');
start('upgrade', kind === 'option-off'
  ? { core: '0', mode: 'none' }
  : kind === 'extractor'
    ? { extractor: '1', mode: 'js-registry' }
    : kind === 'custom-policy' ? { policy: 'custom', mode: 'js-registry' } : {});
if (kind === 'redownload') get('/ts/seg004.ts');
get('/ts/index.m3u8');
played('upgrade');
report({ step: 'ix-done', run: 'upgrade' });
mark('upgrade-end');
snapshot('upgraded', {
  names: three,
  entries: [entry('a', three.slice(0, 2)), entry('b', [three[2]]), entry('c', [three[3]])],
  registry: kind === 'registry-changed' ? 'b'.repeat(64) : 'a'.repeat(64),
});

// the limit with JavaScript blocked
mark('limit-before');
snapshot('limit-before', { names: three, size: 2000000, entries: [entry('a', three.slice(0, 2)), entry('b', [three[2]]), entry('c', [three[3]])] });
start('limit', { limit: '8', policy: 'lfusize' });
report({ step: 'ix-blocking', run: 'limit', error: '' });
get('/fmp4/index.m3u8', 400);
get('/fmp4/seg000.m4s', 1000000);
if (kind === 'js-active') report({ step: 'ix-played', run: 'limit', source: 'x', ok: '1' });
mark('limit-during');
const kept = [P + 'c.mp4', P + 'd.m3u8', P + 'd-1.m4s'];
const keptEntries = kind === 'over-limit'
  ? [entry('c', [kept[0]]), entry('d', kept.slice(1)), entry('e', [P + 'e.m3u8'])]
  : [entry('c', [kept[0]]), entry('d', kept.slice(1))];
snapshot('limit-during', {
  names: kind === 'over-limit' ? [...kept, P + 'e.m3u8', P + 'f.m4s'] : kept,
  size: 2000000,
  entries: keptEntries,
});
report({ step: 'ix-unblocked', run: 'limit' });
report({ step: 'ix-done', run: 'limit' });

// the kill
start('kill');
report({ step: 'ix-downloading', run: 'kill' });
get('/hd/seg000.ts');
snapshot('killed', {
  names: kept,
  parts: kind === 'no-part' ? [] : [P + 'h-1.ts.1.core.part'],
  entries: keptEntries.slice(0, 2),
});
fs.writeFileSync(`${folder}/kill.txt`, kind === 'not-killed' ? 'asked to stop\n' : 'killed 4242 gone\n');

// the restart
start('verify');
report({ step: 'ix-done', run: 'verify' });
snapshot('restarted', {
  names: kind === 'mismatch' ? [...kept, P + 'ghost.ts'] : kept,
  parts: kind === 'part-left' ? [P + 'h-1.ts.1.core.part'] : [],
  entries: [entry('c', [kept[0]]), entry('d', kept.slice(1))],
});
fs.writeFileSync(`${folder}/origin.log`, origin.map((line) => JSON.stringify(line)).join('\n'));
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
  expect "a run in the index mode is accepted" good pass
  expect "the option was off" option-off fail "the option (rustPlayback) was off"
  expect "the option was off: not the index mode" option-off fail "not core-index"
  expect "a urlKeyExtractor was set" extractor fail "a urlKeyExtractor was set"
  expect "a custom policy keeps the registry" custom-policy fail "not a built-in one"
  expect "the seed run was already in the index mode" seed-index fail "was in the index mode"
  expect "a video was downloaded again" redownload fail "the origin was asked for /ts/seg004.ts"
  expect "the old registry file was changed" registry-changed fail "the registry file changed"
  expect "the app was active while it should be blocked" js-active fail "while it was blocked"
  expect "more bytes than the limit" over-limit fail "the limit is 8 MB"
  expect "the kill came with nothing in flight" no-part fail "nothing was in flight"
  expect "the process was asked to stop" not-killed fail "kill.txt does not say"
  expect "a file the index does not list" mismatch fail "is on disk and not in the index"
  expect "a part file left after the restart" part-left fail "part files left"
  [ "$FAILURES" = 0 ]
  exit
fi

# --- the device -----------------------------------------------------------------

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

# one cell ------------------------------------------------------------------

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

# The device of this cell: each of these calls the one of its platform.
app_launch() { "app_launch_$PLATFORM" "$@"; }
app_pid() { "app_pid_$PLATFORM"; }
app_stop() { "app_stop_$PLATFORM"; }
app_kill9() { "app_kill9_$PLATFORM" "$@"; }
app_screenshot() { "app_screenshot_$PLATFORM" "$@"; }
app_collect() { "app_collect_$PLATFORM"; }
dev_files() { "dev_files_$PLATFORM"; }
dev_cat() { "dev_cat_$PLATFORM" "$@"; }

# --- Android --------------------------------------------------------------------

device_android() {
  local droid="$REPO/$APP/android" apk properties before
  BUILT_CHECK_CORE="$BUILT_CHECK_CORE android"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" android >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for Android does not build (see rust-build.log)"
  if [ "$APP" = example-expo ]; then
    expo_prebuild android || die build BUILD_FAILED "expo prebuild for Android failed"
    properties="$droid/gradle.properties"
    grep -q '^android.enableMinifyInReleaseBuilds=' "$properties" ||
      printf '\nandroid.enableMinifyInReleaseBuilds=true\n' >>"$properties"
    sed -i '' 's/^android.enableMinifyInReleaseBuilds=.*/android.enableMinifyInReleaseBuilds=true/' "$properties"
  fi
  rm -f "$droid/app/build/outputs/mapping/release/mapping.txt"
  android_app_build "$APP" arm64-v8a "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the Android Release build of $APP failed (see build.log)"
  [ -s "$droid/app/build/outputs/mapping/release/mapping.txt" ] ||
    die build NOT_MINIFIED "the Release build of $APP was not minified (no mapping.txt)"
  apk="$droid/app/build/outputs/apk/release/app-release.apk"
  unzip -l "$apk" | grep 'lib/arm64-v8a/librncv_core\.so' >/dev/null ||
    die build BUILD_FAILED "the APK does not hold the core"
  pass "build: Release app-release.apk with the check core, minified"
  PACKAGE="$(sed -nE "s/^[[:space:]]*applicationId[[:space:]]+['\"]([^'\"]+)['\"].*/\1/p" "$droid/app/build.gradle")"

  before="$("$ADB" devices | awk '/^emulator-[0-9]+\tdevice$/ {print $1; exit}')"
  ADB_SERIAL="$(android_device | tail -1)"
  [ -n "$ADB_SERIAL" ] || not_run "no Android emulator could be booted"
  [ -n "$before" ] || STARTED_EMULATOR=1
  ANDROID=("$ADB" -s "$ADB_SERIAL")
  "${ANDROID[@]}" uninstall "$PACKAGE" >/dev/null 2>&1
  "${ANDROID[@]}" install "$apk" >"$EVIDENCE/install.log" 2>&1 ||
    die launch APP_NOT_ALIVE "install failed (see install.log)"
  # root only to list the cache folder of a non-debuggable app and to kill it
  "${ANDROID[@]}" root >/dev/null 2>&1
  "${ANDROID[@]}" wait-for-device
  "${ANDROID[@]}" reverse tcp:8899 tcp:8899 >/dev/null &&
    "${ANDROID[@]}" reverse tcp:8898 tcp:8898 >/dev/null ||
    not_run "adb reverse failed"
  "${ANDROID[@]}" shell input keyevent KEYCODE_WAKEUP
  "${ANDROID[@]}" shell wm dismiss-keyguard >/dev/null 2>&1
  "${ANDROID[@]}" logcat -G 8M >/dev/null 2>&1
  "${ANDROID[@]}" logcat -c
}

# app_launch <step> <core> <extractor> <policy> <limit>; prints the process id
app_launch_android() {
  "${ANDROID[@]}" shell "am start -W -n $PACKAGE/.MainActivity -a android.intent.action.VIEW -d 'rncv://index?step=$1&core=$2&extractor=$3&policy=$4&limit=$5'" \
    >>"$EVIDENCE/launch.log" 2>&1
  app_pid_android
}
app_pid_android() { "${ANDROID[@]}" shell pidof "$PACKAGE" | tr -d '\r'; }
app_stop_android() { "${ANDROID[@]}" shell am force-stop "$PACKAGE"; }
# a real kill of the process: not `am force-stop`, which the system does
app_kill9_android() { "${ANDROID[@]}" shell "kill -9 $1"; }
app_screenshot_android() { "${ANDROID[@]}" exec-out screencap -p >"$1"; }
dev_files_android() {
  "${ANDROID[@]}" shell "find /data/data/$PACKAGE/cache /data/data/$PACKAGE/files -type f -exec stat -c '%s %n' {} +" 2>/dev/null |
    tr -d '\r'
}
dev_cat_android() { "${ANDROID[@]}" exec-out cat "$1"; }
app_collect_android() {
  "${ANDROID[@]}" logcat -d -v time >"$EVIDENCE/logcat-all.log"
  grep -F 'APPLOG ' "$EVIDENCE/logcat-all.log" | grep -F 'rncv-core' >"$EVIDENCE/core.log"
  check_log "$EVIDENCE/logcat-all.log" "Process: $PACKAGE|ANR in $PACKAGE|>>> $PACKAGE <<<" crash APP_NOT_ALIVE "crash or ANR"
  check_log "$EVIDENCE/logcat-all.log" "$ANDROID_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/logcat-all.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- iOS ------------------------------------------------------------------------

device_ios() {
  local product exe booted
  BUILT_CHECK_CORE="$BUILT_CHECK_CORE ios"
  RNCV_LOCAL_ORIGINS=1 bash "$REPO/scripts/rust/build.sh" ios >"$EVIDENCE/rust-build.log" 2>&1 ||
    die build BUILD_FAILED "the Rust core for iOS does not build (see rust-build.log)"
  booted="$(xcrun simctl list devices booted | grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')"
  IOS_UDID="${RNCV_IOS_UDID:-$({ xcrun simctl list devices booted; xcrun simctl list devices available; } |
    grep -m1 'iPhone' | grep -oE '[0-9A-F-]{36}')}"
  IOS_UDID="$(RNCV_IOS_UDID="$IOS_UDID" ios_device)" || not_run "no iOS simulator could be booted"
  [ "$booted" = "$IOS_UDID" ] || STARTED_SIMULATOR=1
  if [ "$APP" = example-expo ]; then
    expo_prebuild ios || die build BUILD_FAILED "expo prebuild for iOS failed"
  fi
  ios_app_build "$APP" iphonesimulator with "$EVIDENCE/build.log" ||
    die build BUILD_FAILED "the iOS Release build of $APP failed (see build.log)"
  product="$(ios_app_product "$APP" iphonesimulator with)"
  BUNDLE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$product/Info.plist")"
  EXE="$(/usr/libexec/PlistBuddy -c 'Print CFBundleExecutable' "$product/Info.plist")"
  [ -f "$product/main.jsbundle" ] && grep -qaF 'rncv-core:' "$product/$EXE" ||
    die build BUILD_FAILED "the app has no JavaScript bundle or does not hold the core"
  grep -qaF 'rncv_core_index_start' "$product/$EXE" ||
    die build BUILD_FAILED "the app's core has no index (an older static library)"
  pass "build: Release $EXE.app with the check core and its index"
  xcrun simctl uninstall "$IOS_UDID" "$BUNDLE" >/dev/null 2>&1
  xcrun simctl install "$IOS_UDID" "$product" || die launch APP_NOT_ALIVE "install failed"
  touch "$EVIDENCE/.launched"
  IOS_SINCE="$(date '+%Y-%m-%d %H:%M:%S')"
}

app_launch_ios() {
  xcrun simctl launch "$IOS_UDID" "$BUNDLE" -RNCV_INDEX "$1" -RNCV_CORE "$2" -RNCV_EXTRACTOR "$3" \
    -RNCV_POLICY "$4" -RNCV_LIMIT "$5" | awk -F': ' '{print $2}'
}
app_pid_ios() { xcrun simctl spawn "$IOS_UDID" launchctl list 2>/dev/null | awk -v b="UIKitApplication:$BUNDLE" 'index($3, b) == 1 && $1 ~ /^[0-9]+$/ {print $1; exit}'; }
app_stop_ios() { xcrun simctl terminate "$IOS_UDID" "$BUNDLE" >/dev/null 2>&1; }
# the simulator's processes are processes of this Mac
app_kill9_ios() { kill -9 "$1"; }
app_screenshot_ios() { xcrun simctl io "$IOS_UDID" screenshot "$1" >/dev/null 2>&1; }
dev_files_ios() {
  local container
  container="$(xcrun simctl get_app_container "$IOS_UDID" "$BUNDLE" data)"
  find "$container/Library" "$container/Documents" "$container/tmp" -type f -exec stat -f '%z %N' {} + 2>/dev/null
}
dev_cat_ios() { cat "$1"; }
app_collect_ios() {
  xcrun simctl spawn "$IOS_UDID" log show --start "$IOS_SINCE" --style compact --info \
    --predicate "process == \"$EXE\"" >"$EVIDENCE/device.log" 2>/dev/null
  grep -F 'APPLOG ' "$EVIDENCE/device.log" >"$EVIDENCE/core.log"
  local crashes
  crashes="$(find "$HOME/Library/Logs/DiagnosticReports" -name "$EXE*" -newer "$EVIDENCE/.launched" 2>/dev/null)"
  if [ -n "$crashes" ]; then
    # the process this cell killed is expected to leave no report; any other is a crash
    fail crash APP_NOT_ALIVE "new crash report: $crashes"
  else
    pass "crash: no new crash report"
  fi
  check_log "$EVIDENCE/device.log" "$IOS_JS_PATTERN" javascript APP_NOT_ALIVE "unhandled JavaScript error"
  check_log "$EVIDENCE/device.log" "$LOOPBACK_PATTERN" loopback LOOPBACK_BLOCKED "blocked or refused request"
}

# --- run ------------------------------------------------------------------------

LOOPBACK_PATTERN='CLEARTEXT communication to (127\.0\.0\.1|localhost) not permitted|Cleartext HTTP traffic to (127\.0\.0\.1|localhost) not permitted|CleartextNotPermitted|Failed to connect to (localhost)?/127\.0\.0\.1|App Transport Security (policy|has blocked)|NSURLErrorDomain Code=-10(04|22)|Code=-1022'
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

restore_core
for cell in $CELLS; do
  run_cell "${cell%%:*}" "${cell##*:}"
done

if [ "$FAILURES" -gt 0 ]; then
  echo "FAIL $CELL: evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
  exit 1
fi
echo "PASS $NAME: all checks hold, evidence in ${EVIDENCE#"$REPO"/}" | tee -a "$EVIDENCE/result.txt"
