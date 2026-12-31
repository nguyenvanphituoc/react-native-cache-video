// Fails when continuous integration would not catch a broken Rust core, or when
// the 0.8.1 baseline lacks a figure the release is compared against.
//
//   node scripts/lint/ci-check.mjs              check the repository
//   node scripts/lint/ci-check.mjs --self-test
//
// `--workflow <file>` and `--baseline <file>` name other files to check.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKFLOW = join(ROOT, '.github/workflows/ci.yml');
const BASELINE = join(ROOT, 'docs/baseline/rust-only-1.0-baseline.md');

const BRANCHES = ['main', 'release/1.0'];
const TRIGGERS = ['push', 'pull_request'];
const COMMANDS = ['cargo fmt --check', 'cargo test'];
const FIGURES = [
  'memory rise, 600 MiB MP4 download',
  'time to first byte',
  'open a cache of 10,000 files',
  'clear a cache of 10,000 files',
];

const indentOf = (line) => line.length - line.trimStart().length;

// The YAML a workflow file uses: maps, lists, `[a, b]`, `|` blocks and comments.
// Every scalar stays a string. The repository has no YAML package of its own.
export function parseYaml(text) {
  const lines = text.split('\n');
  let at = 0;
  const skip = () => {
    while (at < lines.length && /^\s*(#.*)?$/.test(lines[at])) at += 1;
  };
  const scalar = (raw) => {
    const quoted = /^\s*(['"])(.*?)\1\s*(#.*)?$/.exec(raw);
    if (quoted) return quoted[2];
    const value = raw.replace(/(^|\s)#.*$/, '').trim();
    const list = /^\[(.*)\]$/.exec(value);
    return list ? list[1].split(',').filter((one) => one.trim() !== '').map(scalar) : value;
  };
  const literal = (column) => {
    const block = [];
    while (at < lines.length && (lines[at].trim() === '' || indentOf(lines[at]) > column)) {
      block.push(lines[at++]);
    }
    const margin = Math.min(...block.filter((line) => line.trim()).map(indentOf));
    return block.map((line) => line.slice(margin)).join('\n');
  };
  // The list or map that starts at the next line, when it is indented enough.
  const node = (least) => {
    skip();
    if (at >= lines.length || indentOf(lines[at]) < least) return null;
    const column = indentOf(lines[at]);
    const next = (pattern) => {
      skip();
      return at < lines.length && indentOf(lines[at]) === column ? pattern.exec(lines[at].trim()) : null;
    };
    if (next(/^-(\s|$)/)) {
      const list = [];
      while (next(/^-(\s|$)/)) {
        const rest = lines[at].trim().slice(1).trim();
        if (/^[^\s'"[#][^:]*:(\s|$)/.test(rest)) {
          lines[at] = `${' '.repeat(column + 2)}${rest}`;
          list.push(node(column + 2));
        } else {
          at += 1;
          list.push(scalar(rest));
        }
      }
      return list;
    }
    const map = {};
    let entry;
    while ((entry = next(/^([^\s#-][^:]*):(?:\s+(.*))?$/))) {
      const [, key, rest = ''] = entry;
      at += 1;
      if (/^[|>]/.test(rest)) map[key] = literal(column);
      else if (rest !== '' && !rest.startsWith('#')) map[key] = scalar(rest);
      else {
        skip();
        const dash = at < lines.length && /^\s*-(\s|$)/.test(lines[at]);
        map[key] = node(dash ? column : column + 1);
      }
    }
    return map;
  };
  return node(0);
}

const runs = (step, command) =>
  String(step.run ?? '')
    .split('\n')
    .some((line) => line.trim() === command);

// A failure of the step must fail the run, and nothing may skip it.
function softened(where) {
  const problems = [];
  if (![undefined, 'false'].includes(where['continue-on-error'])) problems.push('continue-on-error');
  if (where.if !== undefined) problems.push('if');
  return problems;
}

export function checkWorkflow(workflow) {
  const problems = [];
  for (const trigger of TRIGGERS) {
    const listed = [workflow?.on?.[trigger]?.branches].flat();
    for (const branch of BRANCHES) {
      if (!listed.includes(branch)) problems.push(`on.${trigger}.branches does not list ${branch}`);
    }
  }
  const jobs = Object.entries(workflow?.jobs ?? {});
  const onMacos = jobs.filter(([, job]) => String(job['runs-on']).startsWith('macos'));
  const complete = onMacos.some(([, job]) =>
    COMMANDS.every((command) => (job.steps ?? []).some((step) => runs(step, command)))
  );
  if (!complete) {
    const missing = COMMANDS.filter(
      (command) => !onMacos.some(([, job]) => (job.steps ?? []).some((step) => runs(step, command)))
    );
    problems.push(
      `no macOS job runs both \`${COMMANDS.join('` and `')}\`` +
        (missing.length ? `; missing: ${missing.join(', ')}` : '')
    );
  }
  for (const [name, job] of jobs) {
    for (const step of job.steps ?? []) {
      for (const command of COMMANDS.filter((one) => runs(step, one))) {
        for (const key of [...softened(job), ...softened(step)]) {
          problems.push(`job ${name}: \`${command}\` is under \`${key}\`, so it may not fail the run`);
        }
      }
    }
  }
  return problems;
}

// Rows of the figures table: | figure | value | how measured, or why not |
export function checkBaseline(text) {
  const rows = text
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  const problems = [];
  for (const figure of FIGURES) {
    const found = rows.filter(([name]) => name === figure).length;
    if (found !== 1) problems.push(`baseline: ${found} rows for "${figure}", wanted one`);
  }
  for (const [name, value = '', why = ''] of rows) {
    if (value.startsWith('not measured')) {
      if (why === '' || why === '-') problems.push(`baseline: "${name}" is not measured and gives no reason`);
    } else if (FIGURES.includes(name) && !/\d/.test(value)) {
      problems.push(`baseline: "${name}" has neither a value nor \`not measured\``);
    }
  }
  return problems;
}

function option(name, fallback) {
  const at = process.argv.indexOf(name);
  return at === -1 ? fallback : process.argv[at + 1];
}

function read(file, problems) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    problems.push(`cannot read ${file}`);
    return '';
  }
}

function check() {
  const problems = [];
  const workflow = read(option('--workflow', WORKFLOW), problems);
  const baseline = read(option('--baseline', BASELINE), problems);
  problems.push(...checkWorkflow(parseYaml(workflow)), ...checkBaseline(baseline));
  problems.forEach((problem) => console.error(`FAIL ci-check: ${problem}`));
  console.log(problems.length ? 'FAIL ci-check' : 'PASS ci-check');
  return problems.length ? 1 : 0;
}

const GOOD_WORKFLOW = `name: CI
on:
  push:
    branches:
      - main
      - release/1.0
  pull_request:
    branches: [main, 'release/1.0'] # both
jobs:
  test-rust:
    runs-on: macos-15
    steps:
      - name: Format
        run: cargo fmt --check
      - name: Test
        run: |
          rustc --version
          cargo test
`;

const GOOD_BASELINE = [
  '| figure | value | how measured, or why not |',
  '|---|---|---|',
  ...FIGURES.map((figure) => `| ${figure} | 1 ms | by hand |`),
  '| on a phone | not measured | no phone |',
].join('\n');

// Runs this script on the two texts: [exit code, what it printed].
function runOn(dir, workflow, baseline) {
  const files = [join(dir, 'ci.yml'), join(dir, 'baseline.md')];
  writeFileSync(files[0], workflow);
  writeFileSync(files[1], baseline);
  const args = [fileURLToPath(import.meta.url), '--workflow', files[0], '--baseline', files[1]];
  try {
    return [0, execFileSync(process.execPath, args, { stdio: 'pipe' }).toString()];
  } catch (error) {
    return [error.status, `${error.stdout}${error.stderr}`];
  }
}

function selfTest() {
  const workflow = (from, to) => [GOOD_WORKFLOW.replace(from, to), GOOD_BASELINE];
  const baseline = (from, to) => [GOOD_WORKFLOW, GOOD_BASELINE.replace(from, to)];
  // [what is wrong, the texts, the problem that must be named]
  const refused = [
    ['REQ-1.2 a branch list naming only main', workflow("[main, 'release/1.0']", '[main]'),
      'on.pull_request.branches does not list release/1.0'],
    ['REQ-1.3 no pull_request trigger', workflow(/ {2}pull_request:\n.*\n/, ''),
      'on.pull_request.branches does not list main'],
    ['REQ-2.2 cargo test with continue-on-error',
      workflow('- name: Test\n', '- name: Test\n        continue-on-error: true\n'),
      '`cargo test` is under `continue-on-error`'],
    ['REQ-2.2 a job with continue-on-error',
      workflow('runs-on: macos-15\n', 'runs-on: macos-15\n    continue-on-error: true\n'),
      '`cargo test` is under `continue-on-error`'],
    ['REQ-2.3 no cargo fmt --check', workflow('cargo fmt --check', 'cargo fmt'),
      'missing: cargo fmt --check'],
    ['a test job that is not on macOS', workflow('macos-15', 'ubuntu-latest'),
      'no macOS job runs both'],
    ['REQ-4.3 a required row removed', baseline(/.*time to first byte.*\n/, ''),
      '0 rows for "time to first byte"'],
    ['REQ-4.2 not measured without a reason', baseline('| no phone |', '| - |'),
      '"on a phone" is not measured and gives no reason'],
    ['a row with no value', baseline('| 1 ms |', '| soon |'), 'has neither a value'],
  ];
  const dir = mkdtempSync(join(tmpdir(), 'ci-check-'));
  const failed = [];
  try {
    const [code, out] = runOn(dir, GOOD_WORKFLOW, GOOD_BASELINE);
    if (code !== 0) failed.push(`the good files are refused: ${out}`);
    for (const [what, [ci, figures], problem] of refused) {
      const [status, printed] = runOn(dir, ci, figures);
      if (status !== 1 || !printed.includes(problem)) failed.push(`${what}: exit ${status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  failed.forEach((what) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL ci-check self-test' : 'PASS ci-check self-test');
  return failed.length ? 1 : 0;
}

process.exit(process.argv.includes('--self-test') ? selfTest() : check());
