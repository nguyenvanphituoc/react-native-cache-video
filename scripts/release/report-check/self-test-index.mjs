import { checkIndexMatrix } from './index-matrix.mjs';
import { checkIndexDocs } from './index-docs.mjs';
import {
  indexCellRows,
  indexObservationRows,
  indexMatrixText,
  SCOPE_TEXT,
  indexDocs,
} from './self-test-fixtures.mjs';

export function runIndexChecks(expect) {
  expect('a complete index matrix', checkIndexMatrix(indexMatrixText()), true);
  expect(
    'an index matrix that accepts the oldest system',
    checkIndexMatrix(
      indexMatrixText({
        cells: indexCellRows().replace(
          '| oldest | not accepted | no virtual device of the oldest system is installed',
          '| oldest | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell'
        ),
      })
    ),
    false,
    'cannot be accepted'
  );
  expect(
    'an index matrix with a missing observation',
    checkIndexMatrix(
      indexMatrixText({ observations: indexObservationRows('kill') })
    ),
    false,
    'is missing'
  );
  expect(
    'an index matrix with an accepted cell and no evidence',
    checkIndexMatrix(
      indexMatrixText({
        cells: indexCellRows().replace(
          'artifacts/acceptance/20261212T000000Z-rust-index-cell',
          ''
        ),
      })
    ),
    false,
    'names no stored evidence'
  );
  expect(
    'an index matrix that accepts a real phone',
    checkIndexMatrix(
      indexMatrixText({
        observations: indexObservationRows().replace(
          '| not accepted | cut at betting',
          '| accepted | x'
        ),
      })
    ),
    false,
    'real iPhone and Android phone'
  );
  expect(
    'documents that state the scope first',
    checkIndexDocs(indexDocs()),
    true
  );
  expect(
    'a document with no statement of scope',
    checkIndexDocs(
      indexDocs({ readme: 'The limit holds while JavaScript is busy.' })
    ),
    false,
    'README.md: no paragraph states the scope'
  );
  expect(
    'a claim that the limit holds before the statement of scope',
    checkIndexDocs({
      ...indexDocs(),
      changelog: `# Changelog\n\n## 0.7.0\n\nThe limit holds while JavaScript is busy.\n\n${SCOPE_TEXT}\n`,
    }),
    false,
    'before the statement of scope'
  );
  expect(
    'a document that claims the limit holds in every mode',
    checkIndexDocs(
      indexDocs({
        rust: `${SCOPE_TEXT}\n\nThe count limit holds in every mode.`,
      })
    ),
    false,
    'every mode'
  );
  expect(
    'documents that leave out a known gap',
    checkIndexDocs(indexDocs({ gaps: 'Nothing to say.' })),
    false,
    'the documents do not say'
  );
}
