import { PLATFORMS, evidence, table } from './shared.mjs';

export const INDEX_OBSERVATIONS = ['upgrade', 'limit', 'kill'];

export function checkIndexMatrix(text) {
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
        if (system === 'oldest') {
          if (row.result.toLowerCase() === 'accepted') {
            problems.push(
              `cell ${name}: no virtual device of the oldest system is installed, so it cannot be accepted`
            );
          }
          if (!/no virtual device/i.test(row['evidence or reason'])) {
            problems.push(
              `cell ${name}: the reason must say that no virtual device is installed`
            );
          }
        }
      }
      for (const what of INDEX_OBSERVATIONS) {
        const row = observations.find(
          (r) =>
            r.app === app &&
            r.platform === platform &&
            r.observation.toLowerCase() === what
        );
        if (!row) {
          problems.push(
            `observation "${what}" of ${app} on ${platform} is missing`
          );
        } else {
          judge('observation', row, `${what} ${app} ${platform}`);
        }
      }
    }
  }
  const phones = observations.find(
    (r) => /real (iphone|phone)/i.test(r.observation) || r.platform === 'phones'
  );
  if (
    !phones ||
    phones.result.toLowerCase() !== 'not accepted' ||
    !phones['evidence or reason'].trim()
  ) {
    problems.push(
      'a real iPhone and Android phone: the report must say not accepted, with the reason'
    );
  }
  return problems;
}

// The statement of scope: one paragraph that names the four modes, says which
// keep the JavaScript registry and that the old file is left untouched.
