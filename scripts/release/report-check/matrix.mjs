import { PLATFORMS, evidence, table } from './shared.mjs';

export function checkMatrix(text) {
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
        const row = cells.find(
          (r) => r.app === app && r.platform === platform && r.system === system
        );
        const name = `${app} ${platform} ${system}`;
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
        if (
          system === 'oldest' &&
          !/no virtual device/i.test(row['evidence or reason'])
        ) {
          problems.push(
            `cell ${name}: the reason must say that no virtual device is installed`
          );
        }
      }
    }
  }
  for (const platform of PLATFORMS) {
    for (const what of [
      'playback',
      'seeking',
      'public certificate accepted',
      'self-signed certificate refused',
    ]) {
      const row = observations.find(
        (r) => r.platform === platform && r.observation.toLowerCase() === what
      );
      if (!row) {
        problems.push(`observation "${what}" on ${platform} is missing`);
      } else {
        judge('observation', row, `${what} ${platform}`);
      }
    }
  }
  const phones = observations.find(
    (r) => /real (iphone|phone)/i.test(r.observation) || r.platform === 'phones'
  );
  if (
    !phones ||
    phones.result.toLowerCase() !== 'not accepted' ||
    !/betting/i.test(phones['evidence or reason'])
  ) {
    problems.push(
      'a real iPhone and Android phone: the report must say not accepted, cut at betting'
    );
  }
  return problems;
}
