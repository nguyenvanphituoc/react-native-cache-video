// Checks the publish workflow without running it.
//   node scripts/release/workflow-check.mjs [file]    checks publish.yml
//   node scripts/release/workflow-check.mjs self-test broken copies must fail
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), '../..');
const WORKFLOWS = join(ROOT, '.github/workflows');
// npm trusts this file name, so a rename stops publishing.
const TRUSTED_NAME = 'publish.yml';

const TAG_REF = '${{ inputs.ref || github.event.release.tag_name }}';
const NOT_DRY_RUN = '${{ !inputs.dry_run }}';
const PUBLISHES =
  /\b(npm|yarn|pnpm)( npm)? publish\b|\byarn release\b|\brelease-it\b/;

const run = (command) => (step) => step.run?.trim() === command;
const isPublish = (step) => PUBLISHES.test(step.run ?? '');
const isTagCheck = (step) => step.env?.REF !== undefined;

// The steps the job needs, in the order it has to run them.
const ORDER = [
  ['checkout', (s) => s.uses?.startsWith('actions/checkout@')],
  ['dependency setup', (s) => s.uses === './.github/actions/setup'],
  ['tag check', isTagCheck],
  ['Android NDK install', (s) => s.run?.includes('"ndk;27.1.12297006"')],
  ['Rust toolchain install', run('rustup toolchain install')],
  ['Android core build', run('bash scripts/rust/build.sh android')],
  ['iOS core build', run('bash scripts/rust/build.sh ios')],
  ['library build', run('yarn prepare')],
  ['pack check', run('bash scripts/release/pack-check.sh contents')],
  ['publish', isPublish],
];

// Runs the tag step's own script, as the runner would, against version 1.2.3.
function tagCheckExit(script, ref) {
  const dir = mkdtempSync(join(tmpdir(), 'rncv-tag-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"version":"1.2.3"}');
    return spawnSync('bash', ['-e', '-c', script], {
      cwd: dir,
      env: { ...process.env, REF: ref },
    }).status;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function check(file) {
  const problems = [];
  const expect = (ok, problem) => ok || problems.push(problem);

  expect(
    basename(file) === TRUSTED_NAME,
    `the workflow must be named ${TRUSTED_NAME}`
  );
  const workflow = yaml.load(readFileSync(file, 'utf8'));

  expect(
    workflow.on?.release?.types?.includes('published'),
    'a published release must start it'
  );
  const dryRun = workflow.on?.workflow_dispatch?.inputs?.dry_run;
  expect(
    dryRun?.type === 'boolean' && dryRun.default === true,
    'a manual run needs a boolean dry_run input that defaults to true'
  );

  const jobs = Object.values(workflow.jobs ?? {});
  expect(jobs.length === 1, 'there must be exactly one job');
  const job = jobs[0] ?? {};
  const steps = job.steps ?? [];

  expect(
    String(job['runs-on']).startsWith('macos-'),
    'the job must run on macOS'
  );
  expect(
    job.permissions?.['id-token'] === 'write',
    'the job needs id-token: write'
  );
  expect(
    job.env?.POD_INSTALL === '0',
    'POD_INSTALL must be 0, or yarn install runs pod install'
  );
  expect(job.if === undefined, 'the job must not be conditional');
  expect(
    !job['continue-on-error'] && !steps.some((s) => s['continue-on-error']),
    'nothing may continue on error'
  );

  let previous = { name: 'start', index: -1 };
  for (const [name, matches] of ORDER) {
    const index = steps.findIndex(matches);
    if (index < 0) {
      problems.push(`missing step: ${name}`);
      continue;
    }
    expect(index > previous.index, `${name} must come after ${previous.name}`);
    previous = { name, index };
  }

  expect(
    steps[0]?.with?.ref === TAG_REF,
    'checkout must take the release tag or the given ref'
  );

  // A dry run does everything except publish and read the registry back.
  for (const step of steps) {
    if (isPublish(step)) {
      expect(
        step.if === NOT_DRY_RUN,
        `the publish step must have if: ${NOT_DRY_RUN}`
      );
    } else if (!step.run?.includes('npm view ')) {
      expect(
        step.if === undefined,
        `only publishing may be skipped: ${step.name}`
      );
    }
  }
  expect(
    steps.filter(isPublish).length === 1,
    'there must be exactly one publish step'
  );

  const tagStep = steps.find(isTagCheck);
  if (tagStep) {
    expect(tagStep.env.REF === TAG_REF, 'the tag check must read the tag');
    expect(
      tagCheckExit(tagStep.run, 'v1.2.3') === 0,
      'the tag check refuses a matching tag'
    );
    for (const ref of ['v1.2.4', 'v1.2.3-rc.1', 'main']) {
      expect(
        tagCheckExit(tagStep.run, ref) > 0,
        `the tag check accepts ${ref} for version 1.2.3`
      );
    }
  }

  // The committed workflow is the only one allowed to publish.
  if (resolve(file) === join(WORKFLOWS, TRUSTED_NAME)) {
    for (const other of readdirSync(WORKFLOWS)) {
      if (other === TRUSTED_NAME) continue;
      expect(
        !PUBLISHES.test(readFileSync(join(WORKFLOWS, other), 'utf8')),
        `${other} must not publish`
      );
    }
  }

  return problems;
}

// Each entry breaks one thing and names the complaint it must draw.
const BROKEN = [
  [
    'publish placed before the pack check',
    'publish must come after pack check',
    ({ steps }) => {
      const [publish] = steps.splice(steps.findIndex(isPublish), 1);
      const pack = steps.findIndex((s) => s.run?.includes('pack-check.sh'));
      steps.splice(pack, 0, publish);
    },
  ],
  [
    'no pack check',
    'missing step: pack check',
    ({ steps }) => {
      steps.splice(
        steps.findIndex((s) => s.run?.includes('pack-check.sh')),
        1
      );
    },
  ],
  [
    'pack check allowed to fail',
    'missing step: pack check',
    ({ steps }) => {
      steps.find((s) => s.run?.includes('pack-check.sh')).run += ' || true';
    },
  ],
  [
    'publish runs after a failed step',
    'the publish step must have if',
    ({ steps }) => {
      steps.find(isPublish).if = '${{ always() }}';
    },
  ],
  [
    'publish ignores the dry run',
    'the publish step must have if',
    ({ steps }) => {
      delete steps.find(isPublish).if;
    },
  ],
  [
    'iOS core not built',
    'missing step: iOS core build',
    ({ steps }) => {
      steps.splice(
        steps.findIndex((s) => s.run?.endsWith('build.sh ios')),
        1
      );
    },
  ],
  [
    'Linux runner',
    'the job must run on macOS',
    ({ job }) => {
      job['runs-on'] = 'ubuntu-latest';
    },
  ],
  [
    'tag check that only warns',
    'the tag check accepts v1.2.4',
    ({ steps }) => {
      const step = steps.find(isTagCheck);
      step.run = step.run.replace('exit 1', 'echo mismatch');
    },
  ],
  [
    'dry run off by default',
    'dry_run input that defaults to true',
    ({ workflow }) => {
      workflow.on.workflow_dispatch.inputs.dry_run.default = false;
    },
  ],
];

function selfTest() {
  const source = readFileSync(join(WORKFLOWS, TRUSTED_NAME), 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'rncv-workflow-'));
  let failed = 0;

  const expectRun = (name, fileName, text, status, complaint) => {
    const file = join(dir, fileName);
    writeFileSync(file, text);
    const result = spawnSync(process.execPath, [SCRIPT, file], {
      encoding: 'utf8',
    });
    const ok = result.status === status && result.stderr.includes(complaint);
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
    if (!ok) console.log(`exit ${result.status}\n${result.stderr}`);
  };

  try {
    expectRun('the committed workflow passes', TRUSTED_NAME, source, 0, '');
    expectRun(
      'renamed file',
      'release.yml',
      source,
      1,
      'the workflow must be named'
    );
    for (const [name, complaint, breakIt] of BROKEN) {
      const workflow = yaml.load(source);
      const job = Object.values(workflow.jobs)[0];
      breakIt({ workflow, job, steps: job.steps });
      expectRun(name, TRUSTED_NAME, yaml.dump(workflow), 1, complaint);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return failed;
}

const argument = process.argv[2];
if (argument === 'self-test') {
  process.exitCode = selfTest() ? 1 : 0;
} else {
  const file = argument ?? join(WORKFLOWS, TRUSTED_NAME);
  const problems = existsSync(file) ? check(file) : [`${file} does not exist`];
  for (const problem of problems) console.error(`error: ${problem}`);
  if (problems.length) process.exitCode = 1;
  else console.log(`${basename(file)}: ok`);
}
