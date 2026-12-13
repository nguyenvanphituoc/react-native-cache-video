import { checkMatrix } from './matrix.mjs';
import { checkComparison } from './comparison.mjs';
import { checkSecurity } from './security.mjs';
import {
  cellRows,
  observationRows,
  matrixText,
  barRows,
  comparisonText,
  securityText,
} from './self-test-fixtures.mjs';

export function runReleaseChecks(expect) {
  expect('a complete matrix', checkMatrix(matrixText()), true);
  expect(
    'a matrix with an accepted cell and no evidence',
    checkMatrix(
      matrixText({
        cells: cellRows().replace(
          'artifacts/acceptance/20261212T000000Z-rust-cell',
          ''
        ),
      })
    ),
    false,
    'names no stored evidence'
  );
  expect(
    'a matrix that accepts the oldest system',
    checkMatrix(
      matrixText({
        cells: cellRows().replace(
          '| oldest | not accepted | no virtual device of the oldest system is installed',
          '| oldest | accepted | artifacts/acceptance/20261212T000000Z-rust-cell'
        ),
      })
    ),
    false,
    'cannot be accepted'
  );
  expect(
    'a matrix with a missing observation',
    checkMatrix(matrixText({ observations: observationRows('self-signed') })),
    false,
    'is missing'
  );
  expect('a complete comparison', checkComparison(comparisonText()), true);
  expect(
    'a figure with no reason',
    checkComparison(comparisonText({ missing: 'start time ios on' })),
    false,
    'neither a number'
  );
  expect(
    'a figure not labelled virtual-device',
    checkComparison(comparisonText({ label: 'device' })),
    false,
    'virtual-device'
  );
  expect(
    'a figure of one run',
    checkComparison(comparisonText({ runs: 1 })),
    false,
    'at least 3'
  );
  expect(
    'a figure that is missing',
    checkComparison(comparisonText({ drop: 'cache hit rate android on' })),
    false,
    'missing'
  );
  expect(
    'a worse figure that the report calls fine',
    checkComparison(comparisonText({ on: 150 }, barRows(150, 'yes'))),
    false,
    'but the report says'
  );
  expect(
    'a worse figure that the report names',
    checkComparison(comparisonText({ on: 150 })),
    true
  );
  expect(
    'a finding with a disposition',
    checkSecurity(securityText('| F1 | a | fixed | | n/a |')),
    true
  );
  expect(
    'a finding with no disposition',
    checkSecurity(securityText('| F1 | a | | | n/a |')),
    false,
    'no disposition'
  );
  expect(
    'an accepted finding with no reason',
    checkSecurity(securityText('| F1 | a | accepted | | yes |')),
    false,
    'no reason'
  );
}
