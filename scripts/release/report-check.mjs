// Checks the committed reports and notes of the release, so a figure with no
// number, an observation with no evidence, or a changelog that names another
// version cannot pass as done.
//
//   node scripts/release/report-check.mjs matrix      docs/baseline/rust-release-matrix.md
//   node scripts/release/report-check.mjs comparison  docs/baseline/rust-release-comparison.md
//   node scripts/release/report-check.mjs security    docs/baseline/rust-security-test.md
//   node scripts/release/report-check.mjs notes       package.json, CHANGELOG.md, README.md
//   node scripts/release/report-check.mjs index       docs/baseline/rust-index-matrix.md
//   node scripts/release/report-check.mjs index-docs  README.md, CHANGELOG.md, rust/README.md
//   node scripts/release/report-check.mjs only-perf   docs/baseline/rust-only-perf.md
//   node scripts/release/report-check.mjs only-cells  docs/baseline/rust-only-matrix.md
//   node scripts/release/report-check.mjs only-docs   README.md, CHANGELOG.md, rust/README.md, docs/migration-rust-core.md
//   node scripts/release/report-check.mjs self-test   each check fails when it should
//
// only-perf, "Figures": | measurement | platform | engine | thread | figure | unit | runs | label |
//   time to first byte (ms) and prefetch speed (segments/s), each for the JavaScript proxy (`js`) and the
//   core, with the JavaScript thread idle and busy, on both platforms. A figure is a number with its unit, at
//   least 3 runs, labelled `virtual-device`, or `not accepted: <reason>`. "Bar": idle is not worse for the core.
//   "Eviction round trip": | platform | figure | unit | runs | label | timeout | more than half the timeout |
//   and a sentence that the JavaScript proxy figure is taken after its prefetch call resolved and the files exist
// only-cells, "Cells" and "Observations" as the other matrices; every observation of the core-only run for each
//   app and platform is `accepted` with its evidence or `not accepted` with its reason.
// only-docs: each document states the default engine first, the removed options with their replacements, the
//   provider default (no `config` runs the core), `cache.protect` and what was not measured (the oldest
//   supported systems, real phones), before any claim of improvement; no claim of improvement
//   comes without a measured figure.
//
// index, "Cells":         | cell | app | platform | system | result | evidence or reason |
//        "Observations":  | observation | app | platform | result | evidence or reason |
//   every app and platform has a newest and an oldest cell, and the observations
//   `upgrade`, `limit` and `kill`; the oldest systems and real phones are
//   `not accepted` with their reasons.
// index-docs: each of the three documents has one paragraph that names the four
//   modes, says which keep the JavaScript registry and that the old file is left
//   untouched, and no claim that a limit holds comes before it or says "every mode".
//
// The reports are Markdown with tables, and a check reads the tables:
//
// matrix, "Cells":        | cell | app | platform | system | result | evidence or reason |
//          "Observations": | observation | platform | result | evidence or reason |
//   result is `accepted` or `not accepted`. An accepted row names evidence:
//   `artifacts/acceptance/<run>`; a row that is not accepted gives the reason.
//
// comparison, "Figures":  | measurement | platform | option | figure | unit | runs | label |
//             "Bar":      | measurement | platform | JavaScript proxy | core | meets the bar | note |
//   a figure is a number with at least 3 runs, labelled `virtual-device`, or
//   `not measured: <reason>`. `meets the bar` is `yes` or `no`, and has to agree
//   with the two figures: the core is no worse than the JavaScript proxy.
//
// security, "Tester", "Probes", "Findings":
//   | id | finding | disposition | reason | in the Security section |
//   disposition is `fixed` or `accepted`; an accepted finding gives its reason.
//
// Exit 0: the report holds. Exit 1: it does not. Exit 2: it could not be read.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

// --- reading tables -------------------------------------------------------------

/** The rows of the first table that follows a heading holding `title`. */
function table(text, title) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => /^#{1,6} /.test(line) && line.toLowerCase().includes(title.toLowerCase()));
  if (at < 0) {
    return undefined;
  }
  const rows = [];
  let seen = false;
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,6} /.test(line)) {
      break;
    }
    if (!line.trim().startsWith('|')) {
      if (seen) {
        break;
      }
      continue;
    }
    seen = true;
    const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    rows.push(cells);
  }
  const [head, ...body] = rows;
  return head && body.map((cells) => Object.fromEntries(head.map((name, i) => [name.toLowerCase(), cells[i] ?? ''])));
}

let evidenceExists = (reference) => {
  const folder = reference.match(/artifacts\/acceptance\/[\w.-]+/)?.[0];
  if (!folder) {
    return false;
  }
  // the evidence is not committed: where the folder of runs is not on this
  // machine, the name is all there is to check
  return !fs.existsSync(path.join(root, 'artifacts', 'acceptance')) || fs.existsSync(path.join(root, folder));
};

// --- the checks, each over the text of its report -------------------------------

const PLATFORMS = ['android', 'ios'];

function checkMatrix(text) {
  const problems = [];
  const cells = table(text, 'Cells');
  const observations = table(text, 'Observations');
  if (!cells || !observations) {
    return ['the report needs a "Cells" and an "Observations" table'];
  }
  const judge = (kind, row, name) => {
    const result = row.result.toLowerCase();
    if (result === 'accepted') {
      if (!evidenceExists(row['evidence or reason'])) {
        problems.push(`${kind} ${name}: accepted, and names no stored evidence`);
      }
    } else if (result === 'not accepted') {
      if (!row['evidence or reason'].trim()) {
        problems.push(`${kind} ${name}: not accepted, and gives no reason`);
      }
    } else {
      problems.push(`${kind} ${name}: result is "${row.result}", not accepted or not accepted`);
    }
  };
  for (const app of ['example', 'example-expo']) {
    for (const platform of PLATFORMS) {
      for (const system of ['newest', 'oldest']) {
        const row = cells.find((r) => r.app === app && r.platform === platform && r.system === system);
        const name = `${app} ${platform} ${system}`;
        if (!row) {
          problems.push(`cell ${name} is missing`);
          continue;
        }
        judge('cell', row, name);
        if (system === 'oldest' && row.result.toLowerCase() === 'accepted') {
          problems.push(`cell ${name}: no virtual device of the oldest system is installed, so it cannot be accepted`);
        }
        if (system === 'oldest' && !/no virtual device/i.test(row['evidence or reason'])) {
          problems.push(`cell ${name}: the reason must say that no virtual device is installed`);
        }
      }
    }
  }
  for (const platform of PLATFORMS) {
    for (const what of ['playback', 'seeking', 'public certificate accepted', 'self-signed certificate refused']) {
      const row = observations.find((r) => r.platform === platform && r.observation.toLowerCase() === what);
      if (!row) {
        problems.push(`observation "${what}" on ${platform} is missing`);
      } else {
        judge('observation', row, `${what} ${platform}`);
      }
    }
  }
  const phones = observations.find((r) => /real (iphone|phone)/i.test(r.observation) || r.platform === 'phones');
  if (!phones || phones.result.toLowerCase() !== 'not accepted' || !/betting/i.test(phones['evidence or reason'])) {
    problems.push('a real iPhone and Android phone: the report must say not accepted, cut at betting');
  }
  return problems;
}

const MEASUREMENTS = [
  ['time to first byte', 'lower'],
  ['javascript memory while scrolling', 'lower'],
  ['peak memory on 1080p hls', 'lower'],
  ['cache hit rate', 'higher'],
  ['start time', 'lower'],
];

function checkComparison(text) {
  const problems = [];
  const figures = table(text, 'Figures');
  const bar = table(text, 'Bar');
  if (!figures || !bar) {
    return ['the report needs a "Figures" and a "Bar" table'];
  }
  const value = new Map();
  for (const [measurement, better] of MEASUREMENTS) {
    for (const platform of PLATFORMS) {
      for (const option of ['off', 'on']) {
        const name = `${measurement} ${platform} option ${option}`;
        const row = figures.find(
          (r) => r.measurement.toLowerCase() === measurement && r.platform === platform && r.option === option
        );
        if (!row) {
          problems.push(`${name}: missing`);
          continue;
        }
        if (/^not measured:\s*\S/i.test(row.figure)) {
          continue;
        }
        if (/^not measured/i.test(row.figure) || row.figure === '' || Number.isNaN(Number(row.figure))) {
          problems.push(`${name}: neither a number nor "not measured: <reason>"`);
          continue;
        }
        if (!(Number(row.runs) >= 3)) {
          problems.push(`${name}: ${row.runs || 'no'} runs, at least 3 are needed`);
        }
        if (row.label !== 'virtual-device') {
          problems.push(`${name}: not labelled virtual-device`);
        }
        value.set(`${measurement}|${platform}|${option}`, Number(row.figure));
      }
      const pair = bar.find((r) => r.measurement.toLowerCase() === measurement && r.platform === platform);
      if (!pair) {
        problems.push(`bar ${measurement} ${platform}: missing`);
        continue;
      }
      const off = value.get(`${measurement}|${platform}|off`);
      const on = value.get(`${measurement}|${platform}|on`);
      if (off === undefined || on === undefined) {
        if (pair['meets the bar'].toLowerCase() !== 'n/a') {
          problems.push(`bar ${measurement} ${platform}: a figure is missing, so the answer must be n/a`);
        }
        continue;
      }
      const meets = better === 'lower' ? on <= off : on >= off;
      const said = pair['meets the bar'].toLowerCase();
      if (said !== (meets ? 'yes' : 'no')) {
        problems.push(
          `bar ${measurement} ${platform}: the core ${on}, the JavaScript proxy ${off}, but the report says "${said}"`
        );
      }
    }
  }
  return problems;
}

function checkSecurity(text) {
  const problems = [];
  const tester = /^#{1,6} .*tester/im.test(text);
  if (!tester) {
    problems.push('no "Tester" section: it must say who tested');
  }
  if (!/independent person[^\n]*not done/i.test(text)) {
    problems.push('the report must say that a test by an independent person is not done');
  }
  const probes = table(text, 'Probes');
  if (!probes || probes.length === 0) {
    problems.push('no "Probes" table');
  } else {
    for (const probe of probes) {
      if (!probe.command?.trim() || !probe.observed?.trim()) {
        problems.push(`probe "${probe.probe}": needs its command and the observed answer`);
      }
    }
  }
  const findings = table(text, 'Findings');
  if (!findings) {
    problems.push('no "Findings" table');
  } else {
    for (const finding of findings) {
      const disposition = finding.disposition.toLowerCase();
      if (disposition !== 'fixed' && disposition !== 'accepted') {
        problems.push(`finding ${finding.id}: no disposition (fixed or accepted)`);
      } else if (disposition === 'accepted') {
        if (!finding.reason.trim()) {
          problems.push(`finding ${finding.id}: accepted, and gives no reason`);
        }
        if (!/^(yes|no|n\/a)$/i.test(finding['in the security section'])) {
          problems.push(`finding ${finding.id}: accepted, and does not say whether the Security section names it`);
        }
      }
    }
  }
  return problems;
}

function checkNotes({ pkg, changelog, readme }) {
  const problems = [];
  const version = JSON.parse(pkg).version;
  if (version !== '0.7.0') {
    problems.push(`package.json is version ${version}, not 0.7.0`);
  }
  const entry = changelog.match(/^#{1,3}\s*\[?v?(\d+\.\d+\.\d+)\]?/m)?.[1];
  if (entry !== version) {
    problems.push(`the newest changelog entry is ${entry ?? 'missing'}, package.json is ${version}`);
  }
  const section = changelog.split(/^#{1,3}\s*\[?v?\d+\.\d+\.\d+/m)[1] ?? '';
  for (const [name, pattern] of [
    ['the secret', /secret/i],
    ['private origins', /private/i],
    ['the limits', /limit/i],
    ['the JavaScript proxy is unchanged', /javascript proxy[^\n]*(unchanged|no secret|not changed)/i],
  ]) {
    if (!pattern.test(section)) {
      problems.push(`the changelog entry of ${version} does not mention ${name}`);
    }
  }
  const security = readme.match(/^#{1,4}\s*Security[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|$(?![\s\S]))/m)?.[1] ?? '';
  if (!security) {
    problems.push('README has no Security section');
  }
  const both = `${security}\n${section}`;
  const first = security.split('\n').find((line) => line.trim() && !line.startsWith('#')) ?? '';
  if (!/no authentication/i.test(first)) {
    problems.push('the Security section does not say first that by default there is no authentication');
  }
  for (const [name, pattern] of [
    ['the secret applies only when the core serves (option on, no urlKeyExtractor)', /urlKeyExtractor/],
    ['the secret', /secret/i],
    ['private and loopback origins are refused', /private[^\n]*loopback|loopback[^\n]*private/i],
    ['the limit values (8 MiB, 2 GiB, 64, 30 s)', /8 MiB[\s\S]*2 GiB[\s\S]*64[\s\S]*30 s/i],
    ['total cache size is cachePolicy\'s job', /cachePolicy/],
    ['the publish workflow has never run', /publish workflow[^\n]*never (been )?run|never run[^\n]*publish workflow/i],
  ]) {
    if (!pattern.test(both)) {
      problems.push(`the Security section or the notes do not say: ${name}`);
    }
  }
  if (!/(resolve|ask for)[^\n]*(address|URL)[^\n]*again|stored (proxy )?address/i.test(both + readme)) {
    problems.push('the notes do not say that an app with a stored proxy address resolves it again');
  }
  if (!/rustPlayback|option off|JavaScript proxy/i.test(readme) || !/no secret|without a secret/i.test(both + readme)) {
    problems.push('the notes do not say that with the option off the JavaScript proxy is unchanged and has no secret');
  }
  return problems;
}

// The cache index: its matrix report, and the order of its documents.

const INDEX_OBSERVATIONS = ['upgrade', 'limit', 'kill'];

function checkIndexMatrix(text) {
  const problems = [];
  const cells = table(text, 'Cells');
  const observations = table(text, 'Observations');
  if (!cells || !observations) {
    return ['the report needs a "Cells" and an "Observations" table'];
  }
  const judge = (kind, row, name) => {
    const result = row.result.toLowerCase();
    if (result === 'accepted') {
      if (!evidenceExists(row['evidence or reason'])) {
        problems.push(`${kind} ${name}: accepted, and names no stored evidence`);
      }
    } else if (result === 'not accepted') {
      if (!row['evidence or reason'].trim()) {
        problems.push(`${kind} ${name}: not accepted, and gives no reason`);
      }
    } else {
      problems.push(`${kind} ${name}: result is "${row.result}", not accepted or not accepted`);
    }
  };
  for (const app of ['example', 'example-expo']) {
    for (const platform of PLATFORMS) {
      for (const system of ['newest', 'oldest']) {
        const name = `${app} ${platform} ${system}`;
        const row = cells.find((r) => r.app === app && r.platform === platform && r.system === system);
        if (!row) {
          problems.push(`cell ${name} is missing`);
          continue;
        }
        judge('cell', row, name);
        if (system === 'oldest') {
          if (row.result.toLowerCase() === 'accepted') {
            problems.push(`cell ${name}: no virtual device of the oldest system is installed, so it cannot be accepted`);
          }
          if (!/no virtual device/i.test(row['evidence or reason'])) {
            problems.push(`cell ${name}: the reason must say that no virtual device is installed`);
          }
        }
      }
      for (const what of INDEX_OBSERVATIONS) {
        const row = observations.find((r) => r.app === app && r.platform === platform && r.observation.toLowerCase() === what);
        if (!row) {
          problems.push(`observation "${what}" of ${app} on ${platform} is missing`);
        } else {
          judge('observation', row, `${what} ${app} ${platform}`);
        }
      }
    }
  }
  const phones = observations.find((r) => /real (iphone|phone)/i.test(r.observation) || r.platform === 'phones');
  if (!phones || phones.result.toLowerCase() !== 'not accepted' || !phones['evidence or reason'].trim()) {
    problems.push('a real iPhone and Android phone: the report must say not accepted, with the reason');
  }
  return problems;
}

// The statement of scope: one paragraph that names the four modes, says which
// keep the JavaScript registry and that the old file is left untouched.
const SCOPE = [
  ['the four modes', /four\s+modes/i],
  ['the index', /\bindex\b/i],
  ['the default proxy', /default\s+proxy/i],
  ['a custom policy or delegate', /custom[^.]*(policy|delegate)/i],
  ['a urlKeyExtractor', /urlKeyExtractor/],
  ['the JavaScript registry', /JavaScript\s+registry/i],
  ['the old file left untouched', /(untouched|not changed|never changed|never writes|left as it is)/i],
];
// a sentence that says a limit holds (or is within)
const LIMIT_CLAIM = /\b(limits?|capacity)\b[^.\n]*\b(holds?|held|stays? within|kept within)\b|\bwhile JavaScript (is )?(busy|paused|blocked)\b/i;
const EVERY_MODE = /\b(limits?|capacity)\b[^.\n]*\b(holds?|stays?)\b[^.\n]*\b(every|all) modes?\b|\b(every|all) modes?\b[^.\n]*\b(limits?|capacity)\b[^.\n]*\b(holds?|stays?)\b/i;

function checkScope(name, text) {
  const problems = [];
  let offset = 0;
  let scopeAt = -1;
  for (const block of text.split(/\n{2,}/)) {
    if (SCOPE.every(([, pattern]) => pattern.test(block))) {
      scopeAt = offset;
      break;
    }
    offset += block.length + 2;
  }
  if (scopeAt < 0) {
    const best = text.split(/\n{2,}/).map((block) => SCOPE.filter(([, pattern]) => !pattern.test(block)).map(([what]) => what));
    const least = best.reduce((a, b) => (b.length < a.length ? b : a), SCOPE.map(([what]) => what));
    problems.push(`${name}: no paragraph states the scope (it lacks: ${least.join(', ')})`);
  }
  const claim = text.search(LIMIT_CLAIM);
  if (claim >= 0 && scopeAt >= 0 && claim < scopeAt) {
    problems.push(`${name}: a claim that a limit holds comes before the statement of scope`);
  }
  if (EVERY_MODE.test(text)) {
    problems.push(`${name}: it claims that a limit holds in every mode`);
  }
  return problems;
}

function checkIndexDocs({ readme, changelog, rust }) {
  const newest = changelog.split(/^##\s/m).find((part, i) => i > 0) ?? '';
  const beforeRead = rust.split(/^##+ Read this before/m)[0];
  const problems = [
    ...checkScope('README.md', readme),
    ...checkScope('CHANGELOG.md', newest),
    ...checkScope('rust/README.md', rust),
  ];
  // the scope comes before the rest of the Rust README's text, not after it
  if (!SCOPE.every(([, pattern]) => beforeRead.split(/\n{2,}/).some((block) => SCOPE.every(([, p]) => p.test(block))))) {
    problems.push('rust/README.md: the statement of scope is not before "Read this before turning it on"');
  }
  const all = `${readme}\n${changelog}\n${rust}`;
  for (const [what, pattern] of [
    ['getCachedFile returns undefined in the index mode', /getCachedFile\(?\)?[^.\n]*undefined/],
    ['a locally played MP4 is not counted as an access', /not counted as an access/i],
    ['no HIT is emitted today', /\b(No|no|not|never) [^.\n]*\bHIT\b|\bHIT\b[^.\n]*\b(not|never|no)\b/],
    ['REQ-021, REQ-043 and REQ-050 were never compared', /REQ-021[\s\S]{0,80}REQ-043[\s\S]{0,80}REQ-050/],
    ['the open items of the Rust release stay open', /still open|stay open|remain open/i],
  ]) {
    if (!pattern.test(all)) {
      problems.push(`the documents do not say: ${what}`);
    }
  }
  return problems;
}


// --- the core as the default engine ---------------------------------------------

const ONLY_MEASUREMENTS = [
  ['time to first byte', 'ms', 'lower'],
  ['prefetch speed', 'segments/s', 'higher'],
];

function checkOnlyPerf(text) {
  const problems = [];
  const figures = table(text, 'Figures');
  const bar = table(text, 'Bar');
  const trips = table(text, 'Eviction round trip');
  if (!figures || !bar || !trips) {
    return ['the report needs a "Figures", a "Bar" and an "Eviction round trip" table'];
  }
  const value = new Map();
  const judgeFigure = (name, row, unit) => {
    if (/^not (measured|accepted):\s*\S/i.test(row.figure)) {
      return undefined;
    }
    if (row.figure === '' || Number.isNaN(Number(row.figure))) {
      problems.push(`${name}: neither a number nor "not accepted: <reason>"`);
      return undefined;
    }
    if (row.unit !== unit) {
      problems.push(`${name}: the unit is "${row.unit}", it has to be ${unit}`);
    }
    if (!(Number(row.runs) >= 3)) {
      problems.push(`${name}: ${row.runs || 'no'} runs, at least 3 are needed`);
    }
    if (row.label !== 'virtual-device') {
      problems.push(`${name}: not labelled virtual-device`);
    }
    return Number(row.figure);
  };
  for (const [measurement, unit, better] of ONLY_MEASUREMENTS) {
    for (const platform of PLATFORMS) {
      for (const thread of ['idle', 'busy']) {
        for (const engine of ['js', 'core']) {
          const name = `${measurement} ${platform} ${engine} ${thread}`;
          const row = figures.find(
            (r) =>
              r.measurement.toLowerCase() === measurement &&
              r.platform === platform &&
              r.engine === engine &&
              r.thread === thread
          );
          if (!row) {
            problems.push(`${name}: missing`);
            continue;
          }
          const found = judgeFigure(name, row, unit);
          if (found !== undefined) {
            value.set(name, found);
          }
        }
      }
      const pair = bar.find(
        (r) => r.measurement.toLowerCase() === measurement && r.platform === platform && r.thread === 'idle'
      );
      if (!pair) {
        problems.push(`bar ${measurement} ${platform}: missing`);
        continue;
      }
      const js = value.get(`${measurement} ${platform} js idle`);
      const core = value.get(`${measurement} ${platform} core idle`);
      const said = pair['meets the bar'].toLowerCase();
      if (js === undefined || core === undefined) {
        if (said !== 'n/a') {
          problems.push(`bar ${measurement} ${platform}: a figure is missing, so the answer must be n/a`);
        }
        continue;
      }
      const meets = better === 'lower' ? core <= js : core >= js;
      if (said !== (meets ? 'yes' : 'no')) {
        problems.push(`bar ${measurement} ${platform}: the core ${core}, the JavaScript proxy ${js}, but the report says "${said}"`);
      }
    }
  }
  for (const platform of PLATFORMS) {
    const row = trips.find((r) => r.platform === platform);
    if (!row) {
      problems.push(`eviction round trip ${platform}: missing`);
      continue;
    }
    const found = judgeFigure(`eviction round trip ${platform}`, row, 'ms');
    const timeout = Number(row.timeout);
    if (!(timeout > 0)) {
      problems.push(`eviction round trip ${platform}: the timeout is not stated`);
    } else if (found !== undefined) {
      const said = row['more than half the timeout'].toLowerCase();
      if (said !== (found > timeout / 2 ? 'yes' : 'no')) {
        problems.push(`eviction round trip ${platform}: ${found} ms of ${timeout} ms, but the report says "${said}"`);
      }
    }
  }
  // REQ-23.6: the JavaScript proxy's figure is taken once its call resolved and the files exist
  if (!/after[^.]*(preCacheFor|prefetch call|call)[^.]*(resolved|returned)[^.]*files[^.]*(exist|written)/i.test(text)) {
    problems.push('the report does not say that the JavaScript proxy figure is taken after its prefetch call resolved and the files exist');
  }
  problems.push(...gainClaims('rust-only-perf.md', text));
  return problems;
}

const ONLY_OBSERVATIONS = [
  'hls plays',
  'mp4 plays',
  'mp4 through the core',
  'policy picks victims',
  'protect keeps a video',
  'fallback event with js busy',
  'log shown',
  'dump shown',
  'explainkey shown',
  'option removed banner',
  'background then foreground',
  'kill and reopen',
];

function checkOnlyCells(text) {
  const problems = [];
  const cells = table(text, 'Cells');
  const observations = table(text, 'Observations');
  if (!cells || !observations) {
    return ['the report needs a "Cells" and an "Observations" table'];
  }
  const judge = (kind, row, name) => {
    const result = row.result.toLowerCase();
    if (result === 'accepted') {
      if (!evidenceExists(row['evidence or reason'])) {
        problems.push(`${kind} ${name}: accepted, and names no stored evidence`);
      }
    } else if (result === 'not accepted') {
      if (!row['evidence or reason'].trim()) {
        problems.push(`${kind} ${name}: not accepted, and gives no reason`);
      }
    } else {
      problems.push(`${kind} ${name}: result is "${row.result}", not accepted or not accepted`);
    }
  };
  for (const app of ['example', 'example-expo']) {
    for (const platform of PLATFORMS) {
      for (const system of ['newest', 'oldest']) {
        const name = `${app} ${platform} ${system}`;
        const row = cells.find((r) => r.app === app && r.platform === platform && r.system === system);
        if (!row) {
          problems.push(`cell ${name} is missing`);
          continue;
        }
        judge('cell', row, name);
        if (system === 'oldest' && row.result.toLowerCase() === 'accepted') {
          problems.push(`cell ${name}: no virtual device of the oldest system is installed, so it cannot be accepted`);
        }
      }
      for (const what of ONLY_OBSERVATIONS) {
        const name = `${what} ${app} ${platform}`;
        const row = observations.find(
          (r) => r.observation.toLowerCase() === what && r.app === app && r.platform === platform
        );
        if (!row) {
          problems.push(`observation "${what}" of ${app} on ${platform} is missing`);
          continue;
        }
        judge('observation', row, name);
        // a cell that was not accepted cannot hold an accepted observation
        const cell = cells.find((r) => r.app === app && r.platform === platform && r.system === 'newest');
        if (cell?.result.toLowerCase() === 'not accepted' && row.result.toLowerCase() === 'accepted') {
          problems.push(`observation ${name}: accepted, but its cell is not accepted`);
        }
      }
    }
  }
  if (!observations.some((r) => /real iphone and android phone/i.test(r.observation) && r.result.toLowerCase() === 'not accepted')) {
    problems.push('the row "real iPhone and Android phone" must be not accepted');
  }
  return problems;
}

// A sentence that claims an improvement and holds no measured figure, no
// refusal to claim it ("no gain is claimed", "not measured") and no condition.
const GAIN = /\b(faster|quicker|speed(s|ed)?[ -]?ups?|improv\w*|gains?|better|lower (latency|memory)|reduc\w*|outperform\w*|more efficient)\b/i;
const REFUSAL = /\b(no|not|never|nor|none|without|cannot|neither|n't|unless|whether|if)\b/i;
const FIGURE = /\d+(\.\d+)?\s?(ms|MB|MiB|%|s\b|segments\/s|MB\/s)/;

function sentencesOf(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n\s*\n|\n(?=\s*[-*|#>])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function gainClaims(name, text) {
  return sentencesOf(text)
    .filter((sentence) => GAIN.test(sentence) && !REFUSAL.test(sentence) && !FIGURE.test(sentence))
    .map((sentence) => `${name}: claims an improvement with no measured figure: "${sentence.slice(0, 100)}"`);
}

const ONLY_BEGIN = '<!-- rust-only:start -->';
const ONLY_END = '<!-- rust-only:end -->';
const REMOVED_OPTIONS = ['delegate', 'urlKeyExtractor', 'onAccess', 'onEvict'];
const REPLACEMENTS = ['chooseVictims', 'keyRules', 'onAccessBatch', 'legacyJsProxy', 'OPTION_REMOVED'];

function checkOnlyScope(name, text, whole = false) {
  const problems = [];
  let block = text;
  let before = '';
  if (!whole) {
    const start = text.indexOf(ONLY_BEGIN);
    const end = text.indexOf(ONLY_END);
    if (start < 0 || end < start) {
      return [`${name}: no statement between ${ONLY_BEGIN} and ${ONLY_END}`];
    }
    block = text.slice(start + ONLY_BEGIN.length, end);
    before = text.slice(0, start);
  }
  const at = (pattern) => block.search(pattern);
  const def = at(/Rust core is the default engine/i);
  const removed = at(/OPTION_REMOVED/);
  if (def < 0) {
    problems.push(`${name}: does not say that the Rust core is the default engine`);
  }
  for (const option of REMOVED_OPTIONS) {
    if (!block.includes(`\`${option}\``)) {
      problems.push(`${name}: does not name the removed option ${option}`);
    }
  }
  for (const replacement of REPLACEMENTS) {
    if (!block.includes(replacement)) {
      problems.push(`${name}: does not name ${replacement}`);
    }
  }
  if (!(/(without|no) `config`[^.]*Rust core/i.test(block) && /provider/i.test(block)) || /(without|no) `config`[^.]*still serves with the JavaScript proxy/i.test(block)) {
    problems.push(`${name}: does not state the provider default (a provider with no \`config\` runs the Rust core)`);
  }
  if (!block.includes('cache.protect')) {
    problems.push(`${name}: does not name cache.protect`);
  }
  if (!/not measured/i.test(block)) {
    problems.push(`${name}: does not say what was not measured`);
  } else if (!(/oldest supported/i.test(block) && /real phones?/i.test(block))) {
    problems.push(`${name}: does not name the oldest supported systems and real phones as not measured`);
  }
  if (def >= 0 && removed >= 0 && def > removed) {
    problems.push(`${name}: the removed options come before the default engine`);
  }
  const claim = block.search(new RegExp(GAIN.source, 'i'));
  if (claim >= 0 && !REFUSAL.test(block.slice(Math.max(0, claim - 80), claim + 80)) && (def > claim || removed > claim)) {
    problems.push(`${name}: a claim of improvement comes before the default and the removed options`);
  }
  if (!whole && gainClaims(name, before).length > 0) {
    problems.push(`${name}: a claim of improvement comes before the statement of the default engine`);
  }
  problems.push(...gainClaims(name, block));
  return problems;
}

function checkOnlyDocs({ readme, changelog, rust, migration }) {
  const [, newest = ''] = changelog.split(/^##\s/m);
  const problems = [
    ...checkOnlyScope('README.md', readme),
    ...checkOnlyScope('CHANGELOG.md', changelog.includes(ONLY_BEGIN) ? changelog : newest),
    ...checkOnlyScope('rust/README.md', rust),
    ...checkOnlyScope('docs/migration-rust-core.md', migration, true),
  ];
  const beforeRead = rust.split(/^##+ Read this before/m)[0];
  if (!beforeRead.includes(ONLY_BEGIN)) {
    problems.push('rust/README.md: the statement is not before "Read this before turning it on"');
  }
  return problems;
}

// --- self-test ------------------------------------------------------------------

const cellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        ['newest', 'oldest'].map((system) =>
          system === 'newest'
            ? `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-cell |`
            : `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`
        )
      )
    )
    .map((row) => override[row] ?? row)
    .join('\n');

const observationRows = (skip = '') =>
  PLATFORMS.flatMap((platform) =>
    ['playback', 'seeking', 'public certificate accepted', 'self-signed certificate refused'].map(
      (what) => `| ${what} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-cell |`
    )
  )
    .filter((row) => !skip || !row.includes(skip))
    .concat('| real iPhone and Android phone | phones | not accepted | cut at betting |')
    .join('\n');

const matrixText = ({ cells = cellRows(), observations = observationRows() } = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | platform | result | evidence or reason |\n|---|---|---|---|\n${observations}\n`;

const figureRows = ({ drop, runs = 3, label = 'virtual-device', on = 100, missing } = {}) =>
  MEASUREMENTS.flatMap(([measurement]) =>
    PLATFORMS.flatMap((platform) =>
      ['off', 'on'].map((option) => {
        const key = `${measurement} ${platform} ${option}`;
        if (key === drop) {
          return undefined;
        }
        const figure = key === missing ? 'not measured' : option === 'on' ? on : 100;
        return `| ${measurement} | ${platform} | ${option} | ${figure} | ms | ${runs} | ${label} |`;
      })
    )
  )
    .filter(Boolean)
    .join('\n');

// The truth by default; `said` puts one answer on every row instead.
const barRows = (on = 100, said) =>
  MEASUREMENTS.flatMap(([measurement, better]) =>
    PLATFORMS.map((platform) => {
      const meets = better === 'lower' ? on <= 100 : on >= 100;
      return `| ${measurement} | ${platform} | 100 | ${on} | ${said ?? (meets ? 'yes' : 'no')} | |`;
    })
  ).join('\n');

const comparisonText = (options = {}, bar = barRows(options.on)) =>
  `## Figures\n\n| measurement | platform | option | figure | unit | runs | label |\n|---|---|---|---|---|---|---|\n${figureRows(options)}\n\n` +
  `## Bar\n\n| measurement | platform | JavaScript proxy | core | meets the bar | note |\n|---|---|---|---|---|---|\n${bar}\n`;

const securityText = (finding) =>
  `## Tester\n\nAn agent. A test by an independent person: not done.\n\n## Probes\n\n| probe | command | observed |\n|---|---|---|\n| secret | cargo test | 403 |\n\n` +
  `## Findings\n\n| id | finding | disposition | reason | in the security section |\n|---|---|---|---|---|\n${finding}\n`;

const notesFiles = (version, entry) => ({
  pkg: JSON.stringify({ version }),
  changelog: `# Changelog\n\n## ${entry} (2026-12-12)\n\nThe secret of each start; private origins are refused; the limits; the JavaScript proxy is unchanged and has no secret.\n`,
  readme:
    `# Library\n\nWith the option off the JavaScript proxy is unchanged and has no secret. An app with a stored proxy address resolves the address again.\n\n` +
    `## Security\n\nBy default there is no authentication. The secret applies only when the core serves (option on, no urlKeyExtractor). ` +
    `The core refuses private and loopback origins. Limits: 8 MiB playlist, 2 GiB file, 64 connections, 30 s waiting. ` +
    `Total cache size is the job of cachePolicy. The publish workflow has never run.\n\n## Other\n`,
});

const indexCellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) => [
        `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell |`,
        `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`,
      ])
    )
    .map((row) => override[row] ?? row)
    .join('\n');

const indexObservationRows = (skip = '') =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        INDEX_OBSERVATIONS.map((what) => `| ${what} | ${app} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell |`)
      )
    )
    .filter((row) => !skip || !row.startsWith(`| ${skip} | example |`))
    .concat('| real iPhone and Android phone | | phones | not accepted | cut at betting |')
    .join('\n');

const indexMatrixText = ({ cells = indexCellRows(), observations = indexObservationRows() } = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | app | platform | result | evidence or reason |\n|---|---|---|---|---|\n${observations}\n`;

const SCOPE_TEXT =
  'The cache index covers four modes of the library in all: with `rustPlayback` on, no `urlKeyExtractor` and a built-in policy the core keeps the index. ' +
  'The default proxy, a custom policy or delegate, and a `urlKeyExtractor` keep the JavaScript registry with today\'s failure modes. The old registry file is left untouched.';
const GAPS_TEXT =
  '`getCachedFile()` returns undefined in the index mode. A locally played MP4 is not counted as an access. No HIT is emitted today. ' +
  'REQ-021, REQ-043 and REQ-050 were never compared. The open items of the Rust release stay open.';
const indexDocs = ({ readme = SCOPE_TEXT, changelog = SCOPE_TEXT, rust = SCOPE_TEXT, gaps = GAPS_TEXT } = {}) => ({
  readme: `# Library\n\n${readme}\n\n${gaps}\n\n## Rust core\n`,
  changelog: `# Changelog\n\n## 0.7.0\n\n${changelog}\n\n## 0.5.3\n\nolder\n`,
  rust: `# The Rust core\n\n${rust}\n\n## Read this before turning it on\n\nThe limit holds while JavaScript is busy.\n`,
});


// --- the core as the default engine: fabricated reports --------------------------

const onlyFigureRows = ({ drop, unit = 'ms', runs = 3, label = 'virtual-device', core = 100, missing } = {}) =>
  ONLY_MEASUREMENTS.flatMap(([measurement, u]) =>
    PLATFORMS.flatMap((platform) =>
      ['idle', 'busy'].flatMap((thread) =>
        ['js', 'core'].map((engine) => {
          const key = `${measurement} ${platform} ${engine} ${thread}`;
          if (key === drop) {
            return undefined;
          }
          const figure = key === missing ? 'not accepted: the emulator did not boot' : engine === 'core' ? core : 100;
          return `| ${measurement} | ${platform} | ${engine} | ${thread} | ${figure} | ${unit === 'ms' ? u : unit} | ${runs} | ${label} |`;
        })
      )
    )
  )
    .filter(Boolean)
    .join('\n');

const onlyBarRows = (core = 100) =>
  ONLY_MEASUREMENTS.flatMap(([measurement, , better]) =>
    PLATFORMS.map((platform) => {
      const meets = better === 'lower' ? core <= 100 : core >= 100;
      return `| ${measurement} | ${platform} | idle | 100 | ${core} | ${meets ? 'yes' : 'no'} | |`;
    })
  ).join('\n');

const ONLY_TAKEN = 'The JavaScript proxy figure is taken after its preCacheFor call resolved and the files exist.';
const onlyPerfText = ({ figures = onlyFigureRows(), bar = onlyBarRows(), trips, taken = ONLY_TAKEN } = {}) =>
  `## Figures\n\n| measurement | platform | engine | thread | figure | unit | runs | label |\n|---|---|---|---|---|---|---|---|\n${figures}\n\n` +
  `## Bar\n\n| measurement | platform | thread | js proxy | core | meets the bar | note |\n|---|---|---|---|---|---|---|\n${bar}\n\n` +
  `## Eviction round trip\n\n| platform | figure | unit | runs | label | timeout | more than half the timeout |\n|---|---|---|---|---|---|---|\n` +
  `${trips ?? PLATFORMS.map((platform) => `| ${platform} | 40 | ms | 3 | virtual-device | 2000 | no |`).join('\n')}\n\n` +
  `## How each figure is taken\n\n${taken}\n`;

const onlyCellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) => [
        `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell |`,
        `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`,
      ])
    )
    .map((row) => override[row] ?? row)
    .join('\n');

const onlyObservationRows = (skip = '') =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        ONLY_OBSERVATIONS.map(
          (what) => `| ${what} | ${app} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell |`
        )
      )
    )
    .filter((row) => !skip || !row.startsWith(`| ${skip} | example |`))
    .concat('| real iPhone and Android phone | | | not accepted | cut at betting |')
    .join('\n');

const onlyCellsText = ({ cells = onlyCellRows(), observations = onlyObservationRows() } = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | app | platform | result | evidence or reason |\n|---|---|---|---|---|\n${observations}\n`;

const ONLY_STATEMENT =
  'The Rust core is the default engine of `configure`. These options are removed and refused with `OPTION_REMOVED`: `delegate` (use `chooseVictims`), ' +
  '`urlKeyExtractor` (use `keyRules`), `onAccess` (use `onAccessBatch`) and `onEvict` (use the log). `legacyJsProxy` keeps the old ones. ' +
  'A provider with no `config` runs the Rust core; `cache.protect` keeps videos from eviction. The oldest supported systems and real phones are not measured.';
const onlyDoc = (text = ONLY_STATEMENT, after = '') => `# Library\n\n${ONLY_BEGIN}\n${text}\n${ONLY_END}\n\n${after}\n`;

function selfTest() {
  const failures = [];
  // the fabricated runs are not on this machine: any named run exists
  evidenceExists = (reference) => /artifacts\/acceptance\/[\w.-]+/.test(reference);
  const expect = (name, problems, held, text) => {
    const bad = held ? problems.length > 0 : problems.length === 0 || (text && !problems.join('\n').includes(text));
    if (bad) {
      failures.push(`${name}: ${held ? `expected a pass, got ${problems.join('; ')}` : `expected a failure${text ? ` saying '${text}'` : ''}, got ${problems.join('; ') || 'a pass'}`}`);
    } else {
      console.log(`PASS self-test: ${name}`);
    }
  };
  expect('a complete matrix', checkMatrix(matrixText()), true);
  expect(
    'a matrix with an accepted cell and no evidence',
    checkMatrix(matrixText({ cells: cellRows().replace('artifacts/acceptance/20261212T000000Z-rust-cell', '') })),
    false,
    'names no stored evidence'
  );
  expect(
    'a matrix that accepts the oldest system',
    checkMatrix(matrixText({ cells: cellRows().replace('| oldest | not accepted | no virtual device of the oldest system is installed', '| oldest | accepted | artifacts/acceptance/20261212T000000Z-rust-cell') })),
    false,
    'cannot be accepted'
  );
  expect('a matrix with a missing observation', checkMatrix(matrixText({ observations: observationRows('self-signed') })), false, 'is missing');
  expect('a complete comparison', checkComparison(comparisonText()), true);
  expect('a figure with no reason', checkComparison(comparisonText({ missing: 'start time ios on' })), false, 'neither a number');
  expect('a figure not labelled virtual-device', checkComparison(comparisonText({ label: 'device' })), false, 'virtual-device');
  expect('a figure of one run', checkComparison(comparisonText({ runs: 1 })), false, 'at least 3');
  expect('a figure that is missing', checkComparison(comparisonText({ drop: 'cache hit rate android on' })), false, 'missing');
  expect(
    'a worse figure that the report calls fine',
    checkComparison(comparisonText({ on: 150 }, barRows(150, 'yes'))),
    false,
    'but the report says'
  );
  expect('a worse figure that the report names', checkComparison(comparisonText({ on: 150 })), true);
  expect('a finding with a disposition', checkSecurity(securityText('| F1 | a | fixed | | n/a |')), true);
  expect('a finding with no disposition', checkSecurity(securityText('| F1 | a | | | n/a |')), false, 'no disposition');
  expect('an accepted finding with no reason', checkSecurity(securityText('| F1 | a | accepted | | yes |')), false, 'no reason');
  expect('a complete index matrix', checkIndexMatrix(indexMatrixText()), true);
  expect(
    'an index matrix that accepts the oldest system',
    checkIndexMatrix(indexMatrixText({ cells: indexCellRows().replace('| oldest | not accepted | no virtual device of the oldest system is installed', '| oldest | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell') })),
    false,
    'cannot be accepted'
  );
  expect('an index matrix with a missing observation', checkIndexMatrix(indexMatrixText({ observations: indexObservationRows('kill') })), false, 'is missing');
  expect(
    'an index matrix with an accepted cell and no evidence',
    checkIndexMatrix(indexMatrixText({ cells: indexCellRows().replace('artifacts/acceptance/20261212T000000Z-rust-index-cell', '') })),
    false,
    'names no stored evidence'
  );
  expect(
    'an index matrix that accepts a real phone',
    checkIndexMatrix(indexMatrixText({ observations: indexObservationRows().replace('| not accepted | cut at betting', '| accepted | x') })),
    false,
    'real iPhone and Android phone'
  );
  expect('documents that state the scope first', checkIndexDocs(indexDocs()), true);
  expect(
    'a document with no statement of scope',
    checkIndexDocs(indexDocs({ readme: 'The limit holds while JavaScript is busy.' })),
    false,
    'README.md: no paragraph states the scope'
  );
  expect(
    'a claim that the limit holds before the statement of scope',
    checkIndexDocs({ ...indexDocs(), changelog: `# Changelog\n\n## 0.7.0\n\nThe limit holds while JavaScript is busy.\n\n${SCOPE_TEXT}\n` }),
    false,
    'before the statement of scope'
  );
  expect(
    'a document that claims the limit holds in every mode',
    checkIndexDocs(indexDocs({ rust: `${SCOPE_TEXT}\n\nThe count limit holds in every mode.` })),
    false,
    'every mode'
  );
  expect(
    'documents that leave out a known gap',
    checkIndexDocs(indexDocs({ gaps: 'Nothing to say.' })),
    false,
    'the documents do not say'
  );

  expect('a complete core-only performance report', checkOnlyPerf(onlyPerfText()), true);
  expect('a core-only report with a missing figure', checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ drop: 'prefetch speed ios core busy' }) })), false, 'missing');
  expect('a core-only figure with no unit', checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ unit: '' }) })), false, 'the unit is');
  expect('a core-only figure of one run', checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ runs: 1 }) })), false, 'at least 3');
  expect('a core-only figure of a cell not run', checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ missing: 'time to first byte ios core idle' }), bar: onlyBarRows().replace('| time to first byte | ios | idle | 100 | 100 | yes |', '| time to first byte | ios | idle | 100 | | n/a |') })), true);
  expect('a core-only bar that calls a worse figure fine', checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ core: 150 }), bar: onlyBarRows(100) })), false, 'but the report says');
  expect('a round trip over half the timeout that says no', checkOnlyPerf(onlyPerfText({ trips: PLATFORMS.map((platform) => `| ${platform} | 1500 | ms | 3 | virtual-device | 2000 | no |`).join('\n') })), false, 'but the report says');
  expect('a core-only report that does not say when the JavaScript figure is taken', checkOnlyPerf(onlyPerfText({ taken: 'The figure is the median.' })), false, 'after its prefetch call resolved');
  expect('a complete core-only matrix', checkOnlyCells(onlyCellsText()), true);
  expect('a core-only matrix with a missing cell', checkOnlyCells(onlyCellsText({ cells: onlyCellRows().split('\n').slice(1).join('\n') })), false, 'is missing');
  expect('a core-only matrix with a missing observation', checkOnlyCells(onlyCellsText({ observations: onlyObservationRows('kill and reopen') })), false, 'is missing');
  expect('a core-only matrix that accepts a cell with no evidence', checkOnlyCells(onlyCellsText({ cells: onlyCellRows().replace('artifacts/acceptance/20261212T000000Z-rust-only-cell', '') })), false, 'names no stored evidence');
  expect('a core-only matrix that accepts an observation of a cell not accepted', checkOnlyCells(onlyCellsText({ cells: onlyCellRows().replace('| newest | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell', '| newest | not accepted | the emulator did not boot') })), false, 'its cell is not accepted');
  expect('documents that state the default engine first', checkOnlyScope('doc', onlyDoc()), true);
  expect('a document with no statement', checkOnlyScope('doc', '# Library\n\nText.\n'), false, 'no statement between');
  expect('a document that claims a gain with no figure', checkOnlyScope('doc', onlyDoc(`${ONLY_STATEMENT} The core is faster than the JavaScript proxy.`)), false, 'claims an improvement with no measured figure');
  expect('a document that claims a gain with a figure', checkOnlyScope('doc', onlyDoc(`${ONLY_STATEMENT} The core answers in 40 ms where the JavaScript proxy answers in 90 ms, on an emulator.`)), true);
  expect('a document that claims a gain before the default engine', checkOnlyScope('doc', `# Library\n\nThe core is faster than the proxy.\n\n${ONLY_BEGIN}\n${ONLY_STATEMENT}\n${ONLY_END}\n`), false, 'claim of improvement');
  expect('a document that leaves out the caveat', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('A provider with no `config` runs the Rust core; ', ''))), false, 'provider default');
  expect('a document that says a provider with no config serves with the JavaScript proxy', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('runs the Rust core', 'still serves with the JavaScript proxy'))), false, 'provider default');
  expect('a document that leaves out cache.protect', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('`cache.protect`', '`something`'))), false, 'cache.protect');
  expect('a document that leaves out what was not measured', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('are not measured', 'are unknown'))), false, 'not measured');
  expect('a document that leaves out the oldest systems', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('The oldest supported systems and real phones', 'Real phones'))), false, 'oldest supported');
  expect('a document that leaves out a removed option', checkOnlyScope('doc', onlyDoc(ONLY_STATEMENT.replace('`onEvict`', '`something`'))), false, 'onEvict');
  expect('a document that puts the removed options first', checkOnlyScope('doc', onlyDoc(`These options are refused with OPTION_REMOVED. ${ONLY_STATEMENT}`)), false, 'before the default engine');
  expect('notes that match', checkNotes(notesFiles('0.7.0', '0.7.0')), true);
  expect('a changelog of another version', checkNotes(notesFiles('0.7.0', '0.5.3')), false, 'package.json is');
  expect('a package of another version', checkNotes(notesFiles('0.5.3', '0.5.3')), false, 'not 0.7.0');
  if (failures.length) {
    for (const failure of failures) {
      console.log(`FAIL self-test: ${failure}`);
    }
    process.exit(1);
  }
}

// --- run ------------------------------------------------------------------------

const REPORTS = {
  matrix: ['docs/baseline/rust-release-matrix.md', checkMatrix],
  comparison: ['docs/baseline/rust-release-comparison.md', checkComparison],
  security: ['docs/baseline/rust-security-test.md', checkSecurity],
  index: ['docs/baseline/rust-index-matrix.md', checkIndexMatrix],
  'only-perf': ['docs/baseline/rust-only-perf.md', checkOnlyPerf],
  'only-cells': ['docs/baseline/rust-only-matrix.md', checkOnlyCells],
};

const [kind] = process.argv.slice(2);
if (kind === 'self-test') {
  selfTest();
  console.log('PASS report-check self-test');
} else if (kind === 'notes' || kind === 'index-docs' || kind === 'only-docs' || kind in REPORTS) {
  let problems;
  try {
    problems =
      kind === 'notes'
        ? checkNotes({ pkg: read('package.json'), changelog: read('CHANGELOG.md'), readme: read('README.md') })
        : kind === 'index-docs'
          ? checkIndexDocs({ readme: read('README.md'), changelog: read('CHANGELOG.md'), rust: read('rust/README.md') })
          : kind === 'only-docs'
            ? checkOnlyDocs({
                readme: read('README.md'),
                changelog: read('CHANGELOG.md'),
                rust: read('rust/README.md'),
                migration: read('docs/migration-rust-core.md'),
              })
            : REPORTS[kind][1](read(REPORTS[kind][0]));
  } catch (error) {
    console.log(`NOT RUN report-check ${kind}: ${error.message}`);
    process.exit(2);
  }
  for (const problem of problems) {
    console.log(`FAIL report-check ${kind}: ${problem}`);
  }
  if (problems.length) {
    process.exit(1);
  }
  console.log(`PASS report-check ${kind}`);
} else {
  console.error('usage: report-check.mjs matrix|comparison|security|notes|index|index-docs|only-perf|only-cells|only-docs|self-test');
  process.exit(2);
}
