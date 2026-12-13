import { PLATFORMS, table } from './shared.mjs';

export const MEASUREMENTS = [
  ['time to first byte', 'lower'],
  ['javascript memory while scrolling', 'lower'],
  ['peak memory on 1080p hls', 'lower'],
  ['cache hit rate', 'higher'],
  ['start time', 'lower'],
];

export function checkComparison(text) {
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
          (r) =>
            r.measurement.toLowerCase() === measurement &&
            r.platform === platform &&
            r.option === option
        );
        if (!row) {
          problems.push(`${name}: missing`);
          continue;
        }
        if (/^not measured:\s*\S/i.test(row.figure)) {
          continue;
        }
        if (
          /^not measured/i.test(row.figure) ||
          row.figure === '' ||
          Number.isNaN(Number(row.figure))
        ) {
          problems.push(
            `${name}: neither a number nor "not measured: <reason>"`
          );
          continue;
        }
        if (!(Number(row.runs) >= 3)) {
          problems.push(
            `${name}: ${row.runs || 'no'} runs, at least 3 are needed`
          );
        }
        if (row.label !== 'virtual-device') {
          problems.push(`${name}: not labelled virtual-device`);
        }
        value.set(`${measurement}|${platform}|${option}`, Number(row.figure));
      }
      const pair = bar.find(
        (r) =>
          r.measurement.toLowerCase() === measurement && r.platform === platform
      );
      if (!pair) {
        problems.push(`bar ${measurement} ${platform}: missing`);
        continue;
      }
      const off = value.get(`${measurement}|${platform}|off`);
      const on = value.get(`${measurement}|${platform}|on`);
      if (off === undefined || on === undefined) {
        if (pair['meets the bar'].toLowerCase() !== 'n/a') {
          problems.push(
            `bar ${measurement} ${platform}: a figure is missing, so the answer must be n/a`
          );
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
