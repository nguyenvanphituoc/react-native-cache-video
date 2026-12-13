import { PLATFORMS } from './shared.mjs';
import { MEASUREMENTS } from './comparison.mjs';
import { INDEX_OBSERVATIONS } from './index-matrix.mjs';
import { ONLY_MEASUREMENTS } from './only-perf.mjs';
import { ONLY_OBSERVATIONS } from './only-cells.mjs';
import { ONLY_BEGIN, ONLY_END } from './only-docs.mjs';

export const cellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        ['newest', 'oldest'].map((system) =>
          system === 'newest'
            ? `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-cell |`
            : `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`
        )
      )
    )
    .map((row) => override[row] ?? row)
    .join('\n');

export const observationRows = (skip = '') =>
  PLATFORMS.flatMap((platform) =>
    [
      'playback',
      'seeking',
      'public certificate accepted',
      'self-signed certificate refused',
    ].map(
      (what) =>
        `| ${what} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-cell |`
    )
  )
    .filter((row) => !skip || !row.includes(skip))
    .concat(
      '| real iPhone and Android phone | phones | not accepted | cut at betting |'
    )
    .join('\n');

export const matrixText = ({
  cells = cellRows(),
  observations = observationRows(),
} = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | platform | result | evidence or reason |\n|---|---|---|---|\n${observations}\n`;

export const figureRows = ({
  drop,
  runs = 3,
  label = 'virtual-device',
  on = 100,
  missing,
} = {}) =>
  MEASUREMENTS.flatMap(([measurement]) =>
    PLATFORMS.flatMap((platform) =>
      ['off', 'on'].map((option) => {
        const key = `${measurement} ${platform} ${option}`;
        if (key === drop) {
          return undefined;
        }
        const figure =
          key === missing ? 'not measured' : option === 'on' ? on : 100;
        return `| ${measurement} | ${platform} | ${option} | ${figure} | ms | ${runs} | ${label} |`;
      })
    )
  )
    .filter(Boolean)
    .join('\n');

// The truth by default; `said` puts one answer on every row instead.
export const barRows = (on = 100, said) =>
  MEASUREMENTS.flatMap(([measurement, better]) =>
    PLATFORMS.map((platform) => {
      const meets = better === 'lower' ? on <= 100 : on >= 100;
      return `| ${measurement} | ${platform} | 100 | ${on} | ${
        said ?? (meets ? 'yes' : 'no')
      } | |`;
    })
  ).join('\n');

export const comparisonText = (options = {}, bar = barRows(options.on)) =>
  `## Figures\n\n| measurement | platform | option | figure | unit | runs | label |\n|---|---|---|---|---|---|---|\n${figureRows(
    options
  )}\n\n` +
  `## Bar\n\n| measurement | platform | JavaScript proxy | core | meets the bar | note |\n|---|---|---|---|---|---|\n${bar}\n`;

export const securityText = (finding) =>
  `## Tester\n\nAn agent. A test by an independent person: not done.\n\n## Probes\n\n| probe | command | observed |\n|---|---|---|\n| secret | cargo test | 403 |\n\n` +
  `## Findings\n\n| id | finding | disposition | reason | in the security section |\n|---|---|---|---|---|\n${finding}\n`;

export const notesFiles = (version, entry) => ({
  pkg: JSON.stringify({ version }),
  changelog: `# Changelog\n\n## ${entry} (2026-12-12)\n\nThe secret of each start; private origins are refused; the limits; the JavaScript proxy is unchanged and has no secret.\n`,
  readme:
    `# Library\n\nWith the option off the JavaScript proxy is unchanged and has no secret. An app with a stored proxy address resolves the address again.\n\n` +
    `## Security\n\nBy default there is no authentication. The secret applies only when the core serves (option on, no urlKeyExtractor). ` +
    `The core refuses private and loopback origins. Limits: 8 MiB playlist, 2 GiB file, 64 connections, 30 s waiting. ` +
    `Total cache size is the job of cachePolicy. The publish workflow has never run.\n\n## Other\n`,
});

export const indexCellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) => [
        `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell |`,
        `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`,
      ])
    )
    .map((row) => override[row] ?? row)
    .join('\n');

export const indexObservationRows = (skip = '') =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        INDEX_OBSERVATIONS.map(
          (what) =>
            `| ${what} | ${app} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-index-cell |`
        )
      )
    )
    .filter((row) => !skip || !row.startsWith(`| ${skip} | example |`))
    .concat(
      '| real iPhone and Android phone | | phones | not accepted | cut at betting |'
    )
    .join('\n');

export const indexMatrixText = ({
  cells = indexCellRows(),
  observations = indexObservationRows(),
} = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | app | platform | result | evidence or reason |\n|---|---|---|---|---|\n${observations}\n`;

export const SCOPE_TEXT =
  'The cache index covers four modes of the library in all: with `rustPlayback` on, no `urlKeyExtractor` and a built-in policy the core keeps the index. ' +
  "The default proxy, a custom policy or delegate, and a `urlKeyExtractor` keep the JavaScript registry with today's failure modes. The old registry file is left untouched.";
export const GAPS_TEXT =
  '`getCachedFile()` returns undefined in the index mode. A locally played MP4 is not counted as an access. No HIT is emitted today. ' +
  'REQ-021, REQ-043 and REQ-050 were never compared. The open items of the Rust release stay open.';
export const indexDocs = ({
  readme = SCOPE_TEXT,
  changelog = SCOPE_TEXT,
  rust = SCOPE_TEXT,
  gaps = GAPS_TEXT,
} = {}) => ({
  readme: `# Library\n\n${readme}\n\n${gaps}\n\n## Rust core\n`,
  changelog: `# Changelog\n\n## 0.7.0\n\n${changelog}\n\n## 0.5.3\n\nolder\n`,
  rust: `# The Rust core\n\n${rust}\n\n## Read this before turning it on\n\nThe limit holds while JavaScript is busy.\n`,
});

// --- the core as the default engine: fabricated reports --------------------------

export const onlyFigureRows = ({
  drop,
  unit = 'ms',
  runs = 3,
  label = 'virtual-device',
  core = 100,
  missing,
} = {}) =>
  ONLY_MEASUREMENTS.flatMap(([measurement, u]) =>
    PLATFORMS.flatMap((platform) =>
      ['idle', 'busy'].flatMap((thread) =>
        ['js', 'core'].map((engine) => {
          const key = `${measurement} ${platform} ${engine} ${thread}`;
          if (key === drop) {
            return undefined;
          }
          const figure =
            key === missing
              ? 'not accepted: the emulator did not boot'
              : engine === 'core'
              ? core
              : 100;
          return `| ${measurement} | ${platform} | ${engine} | ${thread} | ${figure} | ${
            unit === 'ms' ? u : unit
          } | ${runs} | ${label} |`;
        })
      )
    )
  )
    .filter(Boolean)
    .join('\n');

export const onlyBarRows = (core = 100) =>
  ONLY_MEASUREMENTS.flatMap(([measurement, , better]) =>
    PLATFORMS.map((platform) => {
      const meets = better === 'lower' ? core <= 100 : core >= 100;
      return `| ${measurement} | ${platform} | idle | 100 | ${core} | ${
        meets ? 'yes' : 'no'
      } | |`;
    })
  ).join('\n');

export const ONLY_TAKEN =
  'The JavaScript proxy figure is taken after its preCacheFor call resolved and the files exist.';
export const onlyPerfText = ({
  figures = onlyFigureRows(),
  bar = onlyBarRows(),
  trips,
  taken = ONLY_TAKEN,
} = {}) =>
  `## Figures\n\n| measurement | platform | engine | thread | figure | unit | runs | label |\n|---|---|---|---|---|---|---|---|\n${figures}\n\n` +
  `## Bar\n\n| measurement | platform | thread | js proxy | core | meets the bar | note |\n|---|---|---|---|---|---|---|\n${bar}\n\n` +
  `## Eviction round trip\n\n| platform | figure | unit | runs | label | timeout | more than half the timeout |\n|---|---|---|---|---|---|---|\n` +
  `${
    trips ??
    PLATFORMS.map(
      (platform) => `| ${platform} | 40 | ms | 3 | virtual-device | 2000 | no |`
    ).join('\n')
  }\n\n` +
  `## How each figure is taken\n\n${taken}\n`;

export const onlyCellRows = (override = {}) =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) => [
        `| c | ${app} | ${platform} | newest | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell |`,
        `| c | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`,
      ])
    )
    .map((row) => override[row] ?? row)
    .join('\n');

export const onlyObservationRows = (skip = '') =>
  ['example', 'example-expo']
    .flatMap((app) =>
      PLATFORMS.flatMap((platform) =>
        ONLY_OBSERVATIONS.map(
          (what) =>
            `| ${what} | ${app} | ${platform} | accepted | artifacts/acceptance/20261212T000000Z-rust-only-cell |`
        )
      )
    )
    .filter((row) => !skip || !row.startsWith(`| ${skip} | example |`))
    .concat(
      '| real iPhone and Android phone | | | not accepted | cut at betting |'
    )
    .join('\n');

export const onlyCellsText = ({
  cells = onlyCellRows(),
  observations = onlyObservationRows(),
} = {}) =>
  `## Cells\n\n| cell | app | platform | system | result | evidence or reason |\n|---|---|---|---|---|---|\n${cells}\n\n` +
  `## Observations\n\n| observation | app | platform | result | evidence or reason |\n|---|---|---|---|---|\n${observations}\n`;

export const ONLY_STATEMENT =
  'The Rust core is the default engine of `configure`. These options are removed and refused with `OPTION_REMOVED`: `delegate` (use `chooseVictims`), ' +
  '`urlKeyExtractor` (use `keyRules`), `onAccess` (use `onAccessBatch`) and `onEvict` (use the log). `legacyJsProxy` keeps the old ones. ' +
  'A provider with no `config` runs the Rust core; `cache.protect` keeps videos from eviction. The oldest supported systems and real phones are not measured.';
export const onlyDoc = (text = ONLY_STATEMENT, after = '') =>
  `# Library\n\n${ONLY_BEGIN}\n${text}\n${ONLY_END}\n\n${after}\n`;
