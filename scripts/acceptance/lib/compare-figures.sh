#!/usr/bin/env bash
# rust-compare: the figures of the runs and the committed comparison report.
# Sourced by rust-compare.sh; do not run it.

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
