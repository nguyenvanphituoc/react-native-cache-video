// Fails when a cell script takes a call it cannot run for one it can: an
// unknown cell, none, or too many must end in exit code 2 before anything is
// built or a device is touched.
//
//   node scripts/lint/cells-check.mjs
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ACCEPTANCE = fileURLToPath(new URL('../acceptance/', import.meta.url));

// [script, arguments]
const REFUSED = [
  ['release-cells.sh', ['cli-windows']],
  ['release-cells.sh', ['']],
  ['release-cells.sh', []],
  ['release-cells.sh', ['cli-ios', 'cli-android']],
  ['all-cells.sh', ['cli-ios']],
];

const problems = [];
for (const [script, args] of REFUSED) {
  // the time limit: a script that does not refuse would start a build
  const run = spawnSync('bash', [`${ACCEPTANCE}${script}`, ...args], {
    encoding: 'utf8',
    timeout: 10000,
  });
  const call = `${script} ${args.map((arg) => `'${arg}'`).join(' ')}`.trim();
  if (run.status !== 2)
    problems.push(`${call}: exit ${run.status ?? run.signal}, wanted 2`);
  else if (!run.stderr.includes('usage:'))
    problems.push(`${call}: no usage message`);
  else if (run.stdout !== '')
    problems.push(`${call}: it did something before it refused`);
}

problems.forEach((problem) => console.error(`FAIL cells-check: ${problem}`));
console.log(problems.length ? 'FAIL cells-check' : 'PASS cells-check');
process.exit(problems.length ? 1 : 0);
