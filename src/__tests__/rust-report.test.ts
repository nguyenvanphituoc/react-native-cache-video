/**
 * Spike only: checks the text of the provisional go/no-go report. The evidence
 * folders it cites are not committed, so they are not read here.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const report = readFileSync(
  join(__dirname, '../../docs/baseline/rust-go-no-go.md'),
  'utf8'
);

const section = (text: string, title: string): string => {
  const body = text
    .split(/^## /m)
    .find((part) => part.startsWith(`${title}\n`));
  return body ? body.slice(title.length).trim() : '';
};

/** Data rows of the first table of a section, each as its trimmed cells. */
const rows = (text: string, title: string): string[][] =>
  section(text, title)
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim())
    );

const RESULTS = ['pass', 'fail', 'not measured'];
const PROCESSOR_TYPES = [
  'arm64-v8a',
  'armeabi-v7a',
  'x86',
  'x86_64',
  'iOS arm64',
];
const LIMIT_BYTES = 3 * 1024 * 1024;
const TIMING =
  /\d(?:[.,]\d+)?[\s-]?(?:ns|µs|us|ms|s|sec|secs|milliseconds?|microseconds?|seconds?|min|mins|minutes?|hours?|days?|weeks?)\b/i;

/** What is wrong with the verdict, given the three criteria rows. */
const verdictProblems = (text: string): string[] => {
  const criteria = rows(text, 'Go criteria');
  const results = criteria.map((cells) => cells[1] ?? '');
  const verdict = /^Verdict: \*\*(go|no-go|no decision)\*\*/m.exec(
    section(text, 'Recommendation')
  )?.[1];
  const problems: string[] = [];
  if (criteria.length !== 3) {
    problems.push('there are not three criteria');
  }
  if (results.some((result) => !RESULTS.includes(result))) {
    problems.push('a criterion has no verdict word');
  }
  if (!verdict) {
    problems.push('no verdict');
  }
  if (verdict === 'go' && results.some((result) => result !== 'pass')) {
    problems.push('go with a criterion that did not pass');
  }
  return problems;
};

describe('Rust go/no-go report', () => {
  it.each([
    'Go criteria',
    'Playback',
    'Size per processor type',
    'Start time',
    'Byte-range answers',
    '16 KB pages',
    'Certificate checking',
    'Recommendation',
    'Needs a real phone',
    'What would change the decision',
    'What the spike did not include',
    'Not run',
  ])('has the section "%s"', (title) => {
    expect(section(report, title)).not.toBe('');
  });

  it('gives each criterion a verdict word and an evidence folder', () => {
    expect(verdictProblems(report)).toEqual([]);
    for (const cells of rows(report, 'Go criteria')) {
      expect(cells[2]).toMatch(/`(artifacts\/|rust\/dist\/evidence)[^`]*`/);
    }
  });

  it('forbids "go" when a criterion is not measured or failed', () => {
    for (const result of ['not measured', 'fail']) {
      const changed = report.replace('| pass |', `| ${result} |`);
      expect(changed).not.toBe(report);
      expect(verdictProblems(changed)).toContain(
        'go with a criterion that did not pass'
      );
    }
  });

  it('has a size row per processor type, never 0 for a missing one', () => {
    const sizes = rows(report, 'Size per processor type');
    expect(sizes.map((cells) => cells[0])).toEqual(PROCESSOR_TYPES);
    for (const [, baseline, withCore, added, limit] of sizes) {
      if (added === 'not measured') {
        expect(limit).toBe('not measured');
        continue;
      }
      expect(Number(added)).toBeGreaterThan(0);
      expect(Number(withCore) - Number(baseline)).toBe(Number(added));
      expect(limit).toBe(Number(added) <= LIMIT_BYTES ? 'within' : 'over');
    }
    const sizeCriterion = rows(report, 'Go criteria')[2]?.[1];
    const measured = sizes.every((cells) => cells[4] !== 'not measured');
    const within = sizes.every((cells) => cells[4] === 'within');
    expect(sizeCriterion).toBe(
      within ? 'pass' : measured ? 'fail' : 'not measured'
    );
  });

  it('records the start time as not measured, waiting for a phone', () => {
    expect(section(report, 'Start time')).toMatch(/not measured/i);
    expect(section(report, 'Start time')).toMatch(/phone/i);
  });

  it('holds no timing figure', () => {
    expect('it took 12 ms').toMatch(TIMING);
    expect(report.split('\n').filter((line) => TIMING.test(line))).toEqual([]);
  });

  it('lists what was not run as not accepted', () => {
    const notRun = section(report, 'Not run');
    for (const item of [
      'example-expo',
      'Physical phones',
      'arm64-v8a',
      'Oldest',
      'rustfmt',
      'clippy',
    ]) {
      expect(notRun).toContain(item);
    }
    for (const cells of rows(report, 'Not run')) {
      expect(cells[1]).toMatch(/^not accepted: /);
    }
  });
});
