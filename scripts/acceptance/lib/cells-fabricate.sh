#!/usr/bin/env bash
# rust-cells: fabricated evidence for the self-test.
# Sourced by rust-cells.sh; do not run it.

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
