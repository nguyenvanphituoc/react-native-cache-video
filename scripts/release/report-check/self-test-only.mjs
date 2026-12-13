import { PLATFORMS } from './shared.mjs';
import { checkOnlyPerf } from './only-perf.mjs';
import { checkOnlyCells } from './only-cells.mjs';
import {
  onlyFigureRows,
  onlyBarRows,
  onlyPerfText,
  onlyCellRows,
  onlyObservationRows,
  onlyCellsText,
} from './self-test-fixtures.mjs';

export function runOnlyReportChecks(expect) {
  expect(
    'a complete core-only performance report',
    checkOnlyPerf(onlyPerfText()),
    true
  );
  expect(
    'a core-only report with a missing figure',
    checkOnlyPerf(
      onlyPerfText({
        figures: onlyFigureRows({ drop: 'prefetch speed ios core busy' }),
      })
    ),
    false,
    'missing'
  );
  expect(
    'a core-only figure with no unit',
    checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ unit: '' }) })),
    false,
    'the unit is'
  );
  expect(
    'a core-only figure of one run',
    checkOnlyPerf(onlyPerfText({ figures: onlyFigureRows({ runs: 1 }) })),
    false,
    'at least 3'
  );
  expect(
    'a core-only figure of a cell not run',
    checkOnlyPerf(
      onlyPerfText({
        figures: onlyFigureRows({
          missing: 'time to first byte ios core idle',
        }),
        bar: onlyBarRows().replace(
          '| time to first byte | ios | idle | 100 | 100 | yes |',
          '| time to first byte | ios | idle | 100 | | n/a |'
        ),
      })
    ),
    true
  );
  expect(
    'a core-only bar that calls a worse figure fine',
    checkOnlyPerf(
      onlyPerfText({
        figures: onlyFigureRows({ core: 150 }),
        bar: onlyBarRows(100),
      })
    ),
    false,
    'but the report says'
  );
  expect(
    'a round trip over half the timeout that says no',
    checkOnlyPerf(
      onlyPerfText({
        trips: PLATFORMS.map(
          (platform) =>
            `| ${platform} | 1500 | ms | 3 | virtual-device | 2000 | no |`
        ).join('\n'),
      })
    ),
    false,
    'but the report says'
  );
  expect(
    'a core-only report that does not say when the JavaScript figure is taken',
    checkOnlyPerf(onlyPerfText({ taken: 'The figure is the median.' })),
    false,
    'after its prefetch call resolved'
  );
  expect('a complete core-only matrix', checkOnlyCells(onlyCellsText()), true);
  expect(
    'a core-only matrix with a missing cell',
    checkOnlyCells(
      onlyCellsText({ cells: onlyCellRows().split('\n').slice(1).join('\n') })
    ),
    false,
    'is missing'
  );
  expect(
    'a core-only matrix with a missing observation',
    checkOnlyCells(
      onlyCellsText({ observations: onlyObservationRows('kill and reopen') })
    ),
    false,
    'is missing'
  );
  expect(
    'a core-only matrix that accepts a cell with no evidence',
    checkOnlyCells(
      onlyCellsText({
        cells: onlyCellRows().replace(
          'artifacts/acceptance/20261212T000000Z-rust-only-cell',
          ''
        ),
      })
    ),
    false,
    'names no stored evidence'
  );
  expect(
    'a core-only matrix that accepts an observation of a cell not accepted',
    checkOnlyCells(
      onlyCellsText({
        cells: onlyCellRows().replace(
          '| newest | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell',
          '| newest | not accepted | the emulator did not boot'
        ),
      })
    ),
    false,
    'its cell is not accepted'
  );
}
