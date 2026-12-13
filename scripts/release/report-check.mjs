// Checks the committed reports and notes of the release, so a figure with no
// number, an observation with no evidence, or a changelog that names another
// version cannot pass as done.
//
//   node scripts/release/report-check.mjs matrix      docs/baseline/rust-release-matrix.md
//   node scripts/release/report-check.mjs comparison  docs/baseline/rust-release-comparison.md
//   node scripts/release/report-check.mjs security    docs/baseline/rust-security-test.md
//   node scripts/release/report-check.mjs notes       package.json, CHANGELOG.md, README.md, docs/security.md (the Security section)
//   node scripts/release/report-check.mjs index       docs/baseline/rust-index-matrix.md
//   node scripts/release/report-check.mjs index-docs  README.md, docs/architecture.md (the legacy modes), CHANGELOG.md, rust/README.md
//   node scripts/release/report-check.mjs only-perf   docs/baseline/rust-only-perf.md
//   node scripts/release/report-check.mjs only-cells  docs/baseline/rust-only-matrix.md
//   node scripts/release/report-check.mjs only-docs   README.md, CHANGELOG.md, rust/README.md, docs/migration-rust-core.md
//   node scripts/release/report-check.mjs self-test   each check fails when it should
//
// only-perf, "Figures": | measurement | platform | engine | thread | figure | unit | runs | label |
//   time to first byte (ms) and prefetch speed (segments/s), each for the JavaScript proxy (`js`) and the
//   core, with the JavaScript thread idle and busy, on both platforms. A figure is a number with its unit, at
//   least 3 runs, labelled `virtual-device`, or `not accepted: <reason>`. "Bar": idle is not worse for the core.
//   "Eviction round trip": | platform | figure | unit | runs | label | timeout | more than half the timeout |
//   and a sentence that the JavaScript proxy figure is taken after its prefetch call resolved and the files exist
// only-cells, "Cells" and "Observations" as the other matrices; every observation of the core-only run for each
//   app and platform is `accepted` with its evidence or `not accepted` with its reason.
// only-docs: each document states the default engine first, the removed options with their replacements, the
//   provider default (no `config` runs the core), `cache.protect` and what was not measured (the oldest
//   supported systems, real phones), before any claim of improvement; no claim of improvement
//   comes without a measured figure.
//
// index, "Cells":         | cell | app | platform | system | result | evidence or reason |
//        "Observations":  | observation | app | platform | result | evidence or reason |
//   every app and platform has a newest and an oldest cell, and the observations
//   `upgrade`, `limit` and `kill`; the oldest systems and real phones are
//   `not accepted` with their reasons.
// index-docs: each of the three documents has one paragraph that names the four
//   modes, says which keep the JavaScript registry and that the old file is left
//   untouched, and no claim that a limit holds comes before it or says "every mode".
//
// The reports are Markdown with tables, and a check reads the tables:
//
// matrix, "Cells":        | cell | app | platform | system | result | evidence or reason |
//          "Observations": | observation | platform | result | evidence or reason |
//   result is `accepted` or `not accepted`. An accepted row names evidence:
//   `artifacts/acceptance/<run>`; a row that is not accepted gives the reason.
//
// comparison, "Figures":  | measurement | platform | option | figure | unit | runs | label |
//             "Bar":      | measurement | platform | JavaScript proxy | core | meets the bar | note |
//   a figure is a number with at least 3 runs, labelled `virtual-device`, or
//   `not measured: <reason>`. `meets the bar` is `yes` or `no`, and has to agree
//   with the two figures: the core is no worse than the JavaScript proxy.
//
// security, "Tester", "Probes", "Findings":
//   | id | finding | disposition | reason | in the Security section |
//   disposition is `fixed` or `accepted`; an accepted finding gives its reason.
//
// Exit 0: the report holds. Exit 1: it does not. Exit 2: it could not be read.

import { read } from './report-check/shared.mjs';
import { checkMatrix } from './report-check/matrix.mjs';
import { checkComparison } from './report-check/comparison.mjs';
import { checkSecurity } from './report-check/security.mjs';
import { checkNotes } from './report-check/notes.mjs';
import { checkIndexMatrix } from './report-check/index-matrix.mjs';
import { checkIndexDocs } from './report-check/index-docs.mjs';
import { checkOnlyPerf } from './report-check/only-perf.mjs';
import { checkOnlyCells } from './report-check/only-cells.mjs';
import { checkOnlyDocs } from './report-check/only-docs.mjs';
import { selfTest } from './report-check/self-test.mjs';

// --- run ------------------------------------------------------------------------

const REPORTS = {
  'matrix': ['docs/baseline/rust-release-matrix.md', checkMatrix],
  'comparison': ['docs/baseline/rust-release-comparison.md', checkComparison],
  'security': ['docs/baseline/rust-security-test.md', checkSecurity],
  'index': ['docs/baseline/rust-index-matrix.md', checkIndexMatrix],
  'only-perf': ['docs/baseline/rust-only-perf.md', checkOnlyPerf],
  'only-cells': ['docs/baseline/rust-only-matrix.md', checkOnlyCells],
};

const [kind] = process.argv.slice(2);
if (kind === 'self-test') {
  selfTest();
  console.log('PASS report-check self-test');
} else if (
  kind === 'notes' ||
  kind === 'index-docs' ||
  kind === 'only-docs' ||
  kind in REPORTS
) {
  let problems;
  try {
    problems =
      kind === 'notes'
        ? checkNotes({
            pkg: read('package.json'),
            changelog: read('CHANGELOG.md'),
            readme: `${read('docs/security.md')}\n${read('README.md')}`,
          })
        : kind === 'index-docs'
        ? checkIndexDocs({
            readme: `${read('docs/architecture.md')}\n${read('README.md')}`,
            changelog: read('CHANGELOG.md'),
            rust: read('rust/README.md'),
          })
        : kind === 'only-docs'
        ? checkOnlyDocs({
            readme: read('README.md'),
            changelog: read('CHANGELOG.md'),
            rust: read('rust/README.md'),
            migration: read('docs/migration-rust-core.md'),
          })
        : REPORTS[kind][1](read(REPORTS[kind][0]));
  } catch (error) {
    console.log(`NOT RUN report-check ${kind}: ${error.message}`);
    process.exit(2);
  }
  for (const problem of problems) {
    console.log(`FAIL report-check ${kind}: ${problem}`);
  }
  if (problems.length) {
    process.exit(1);
  }
  console.log(`PASS report-check ${kind}`);
} else {
  console.error(
    'usage: report-check.mjs matrix|comparison|security|notes|index|index-docs|only-perf|only-cells|only-docs|self-test'
  );
  process.exit(2);
}
