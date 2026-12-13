import { evidence } from './shared.mjs';
import { runReleaseChecks } from './self-test-release.mjs';
import { runIndexChecks } from './self-test-index.mjs';
import { runOnlyReportChecks } from './self-test-only.mjs';
import { runDocChecks } from './self-test-docs.mjs';

export function selfTest() {
  const failures = [];
  // the fabricated runs are not on this machine: any named run exists
  evidence.exists = (reference) =>
    /artifacts\/acceptance\/[\w.-]+/.test(reference);
  const expect = (name, problems, held, text) => {
    const bad = held
      ? problems.length > 0
      : problems.length === 0 || (text && !problems.join('\n').includes(text));
    if (bad) {
      failures.push(
        `${name}: ${
          held
            ? `expected a pass, got ${problems.join('; ')}`
            : `expected a failure${text ? ` saying '${text}'` : ''}, got ${
                problems.join('; ') || 'a pass'
              }`
        }`
      );
    } else {
      console.log(`PASS self-test: ${name}`);
    }
  };
  runReleaseChecks(expect);
  runIndexChecks(expect);
  runOnlyReportChecks(expect);
  runDocChecks(expect);
  if (failures.length) {
    for (const failure of failures) {
      console.log(`FAIL self-test: ${failure}`);
    }
    process.exit(1);
  }
}
