import { PLATFORMS, evidence, table } from './shared.mjs';

export const ONLY_OBSERVATIONS = [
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

export function checkOnlyCells(text) {
  const problems = [];
  const cells = table(text, 'Cells');
  const observations = table(text, 'Observations');
  if (!cells || !observations) {
    return ['the report needs a "Cells" and an "Observations" table'];
  }
  const judge = (kind, row, name) => {
    const result = row.result.toLowerCase();
    if (result === 'accepted') {
      if (!evidence.exists(row['evidence or reason'])) {
        problems.push(
          `${kind} ${name}: accepted, and names no stored evidence`
        );
      }
    } else if (result === 'not accepted') {
      if (!row['evidence or reason'].trim()) {
        problems.push(`${kind} ${name}: not accepted, and gives no reason`);
      }
    } else {
      problems.push(
        `${kind} ${name}: result is "${row.result}", not accepted or not accepted`
      );
    }
  };
  for (const app of ['example', 'example-expo']) {
    for (const platform of PLATFORMS) {
      for (const system of ['newest', 'oldest']) {
        const name = `${app} ${platform} ${system}`;
        const row = cells.find(
          (r) => r.app === app && r.platform === platform && r.system === system
        );
        if (!row) {
          problems.push(`cell ${name} is missing`);
          continue;
        }
        judge('cell', row, name);
        if (system === 'oldest' && row.result.toLowerCase() === 'accepted') {
          problems.push(
            `cell ${name}: no virtual device of the oldest system is installed, so it cannot be accepted`
          );
        }
      }
      for (const what of ONLY_OBSERVATIONS) {
        const name = `${what} ${app} ${platform}`;
        const row = observations.find(
          (r) =>
            r.observation.toLowerCase() === what &&
            r.app === app &&
            r.platform === platform
        );
        if (!row) {
          problems.push(
            `observation "${what}" of ${app} on ${platform} is missing`
          );
          continue;
        }
        judge('observation', row, name);
        // a cell that was not accepted cannot hold an accepted observation
        const cell = cells.find(
          (r) =>
            r.app === app && r.platform === platform && r.system === 'newest'
        );
        if (
          cell?.result.toLowerCase() === 'not accepted' &&
          row.result.toLowerCase() === 'accepted'
        ) {
          problems.push(
            `observation ${name}: accepted, but its cell is not accepted`
          );
        }
      }
    }
  }
  if (
    !observations.some(
      (r) =>
        /real iphone and android phone/i.test(r.observation) &&
        r.result.toLowerCase() === 'not accepted'
    )
  ) {
    problems.push(
      'the row "real iPhone and Android phone" must be not accepted'
    );
  }
  return problems;
}

// A sentence that claims an improvement and holds no measured figure, no
// refusal to claim it ("no gain is claimed", "not measured") and no condition.
