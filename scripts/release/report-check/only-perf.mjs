import { PLATFORMS, table } from './shared.mjs';
import { gainClaims } from './only-docs.mjs';

export const ONLY_MEASUREMENTS = [
  ['time to first byte', 'ms', 'lower'],
  ['prefetch speed', 'segments/s', 'higher'],
];

export function checkOnlyPerf(text) {
  const problems = [];
  const figures = table(text, 'Figures');
  const bar = table(text, 'Bar');
  const trips = table(text, 'Eviction round trip');
  if (!figures || !bar || !trips) {
    return [
      'the report needs a "Figures", a "Bar" and an "Eviction round trip" table',
    ];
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
        (r) =>
          r.measurement.toLowerCase() === measurement &&
          r.platform === platform &&
          r.thread === 'idle'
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
          problems.push(
            `bar ${measurement} ${platform}: a figure is missing, so the answer must be n/a`
          );
        }
        continue;
      }
      const meets = better === 'lower' ? core <= js : core >= js;
      if (said !== (meets ? 'yes' : 'no')) {
        problems.push(
          `bar ${measurement} ${platform}: the core ${core}, the JavaScript proxy ${js}, but the report says "${said}"`
        );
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
      problems.push(
        `eviction round trip ${platform}: the timeout is not stated`
      );
    } else if (found !== undefined) {
      const said = row['more than half the timeout'].toLowerCase();
      if (said !== (found > timeout / 2 ? 'yes' : 'no')) {
        problems.push(
          `eviction round trip ${platform}: ${found} ms of ${timeout} ms, but the report says "${said}"`
        );
      }
    }
  }
  // REQ-23.6: the JavaScript proxy's figure is taken once its call resolved and the files exist
  if (
    !/after[^.]*(preCacheFor|prefetch call|call)[^.]*(resolved|returned)[^.]*files[^.]*(exist|written)/i.test(
      text
    )
  ) {
    problems.push(
      'the report does not say that the JavaScript proxy figure is taken after its prefetch call resolved and the files exist'
    );
  }
  problems.push(...gainClaims('rust-only-perf.md', text));
  return problems;
}
