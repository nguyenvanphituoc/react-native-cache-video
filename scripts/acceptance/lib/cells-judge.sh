#!/usr/bin/env bash
# rust-cells: the verdict over the evidence of a cell.
# Sourced by rust-cells.sh; do not run it.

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
