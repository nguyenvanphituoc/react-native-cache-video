#!/usr/bin/env bash
# rust-index: fabricated evidence for the self-test.
# Sourced by rust-index.sh; do not run it.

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
