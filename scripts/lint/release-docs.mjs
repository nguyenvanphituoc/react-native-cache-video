// Fails when the documents do not describe what was built.
//
//   node scripts/lint/release-docs.mjs              check the repository
//   node scripts/lint/release-docs.mjs --self-test
//
// - README.md, docs/architecture.md and docs/migration-rust-core.md each name
//   the one configuration, the core's layout and how to stay on 0.8.1.
// - docs/configuration.md lists every option of `CoreConfig`.
// - README.md and docs/*.md name a removed option or export only to say it is
//   removed: on the same line, or under a heading that says so.
// - the documents of `SAYS` say what an app would otherwise get wrong, and
//   README.md does not count one HLS video as one entry.
//
// `--root <dir>` names another tree to check.
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const NAMED = [
  'README.md',
  'docs/architecture.md',
  'docs/migration-rust-core.md',
];
const CONFIGURATION = 'docs/configuration.md';
const TYPES = 'src/types/type.d.ts';
const PIN = 'react-native-cache-video@0.8.1';
const LAYERS = ['model', 'view', 'controller', 'ffi'].map(
  (layer) => `rust/src/${layer}`
);

const REMOVED = [
  'legacyJsProxy',
  'delegate',
  'urlKeyExtractor',
  'onAccess',
  'onEvict',
  'cachePolicy',
  'rustPlayback',
  'devMode',
  'FreePolicy',
  'LFUPolicy',
  'LFUSizePolicy',
  'BridgeServer',
  'keyFor',
  'setDefaultCacheKeyPolicy',
];
const SAYS_REMOVED =
  /\b(removed|refused|no longer|is gone|are gone)\b|OPTION_REMOVED/i;
// sentence: the documents that must each have it (wrapped over lines or not)
const SAYS = {
  'neither the `react-native-cache-video-` prefix nor the file extension':
    'docs/known-issues.md docs/configuration.md docs/migration-rust-core.md',
  'a master playlist and each variant played count as separate entries':
    'README.md docs/configuration.md docs/known-issues.md',
  'byte-range HLS video is fetched whole, whatever `segmentCount` is':
    'docs/hls-and-ranges.md docs/known-issues.md',
};
const ONE_ENTRY = /one HLS video is one entry|evicted as one whole asset/i;

// Every option of the `CoreConfig` type, as `section.option` or `option`.
export function configOptions(types) {
  const code = types.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const start = code.indexOf('export interface CoreConfig {');
  if (start === -1) return [];
  const found = [];
  let braces = 0;
  let parens = 0;
  let section = '';
  for (const [token, name] of code.slice(start).matchAll(/(\w+)\??:|[{}()]/g)) {
    if (token === '{') braces += 1;
    else if (token === '}') braces -= 1;
    else if (token === '(') parens += 1;
    else if (token === ')') parens -= 1;
    else if (parens === 0 && braces === 1) {
      section = name;
      found.push({ name, section: true });
    } else if (parens === 0 && braces === 2) {
      found.at(-1).section = false;
      found.push({ name: `${section}.${name}`, section: true });
    }
    if (braces === 0 && token === '}') break;
  }
  // a section is listed by its options, not by itself
  return found.filter((one) => one.section).map((one) => one.name);
}

// The lines that use a removed name as if it still worked.
export function usableRemovedNames(text) {
  const problems = [];
  const headings = [];
  let fenced = false;
  text.split('\n').forEach((line, index) => {
    if (line.startsWith('```')) fenced = !fenced;
    const heading = !fenced && /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      headings.length = heading[1].length - 1;
      headings[heading[1].length - 1] = heading[2];
    }
    if (
      SAYS_REMOVED.test(line) ||
      headings.some((title) => /removed/i.test(title ?? ''))
    )
      return;
    for (const name of REMOVED) {
      if (new RegExp(`\\b${name}\\b`).test(line))
        problems.push({ line: index + 1, name });
    }
  });
  return problems;
}

export function checkTree(root) {
  const problems = [];
  const read = (file) => {
    try {
      return readFileSync(join(root, file), 'utf8');
    } catch {
      problems.push(`cannot read ${file}`);
      return '';
    }
  };

  for (const file of NAMED) {
    const text = read(file);
    if (!/one configuration/i.test(text))
      problems.push(`${file}: does not name the one configuration`);
    for (const layer of LAYERS) {
      if (!text.includes(layer))
        problems.push(`${file}: the core layout does not name ${layer}`);
    }
    if (!text.includes(PIN))
      problems.push(`${file}: does not say how to pin ${PIN}`);
  }

  const options = configOptions(read(TYPES));
  if (options.length === 0)
    problems.push(`${TYPES}: no option of CoreConfig was found`);
  const configuration = read(CONFIGURATION);
  for (const option of options) {
    if (!configuration.includes(`\`${option}\``)) {
      problems.push(`${CONFIGURATION}: the option \`${option}\` is missing`);
    }
  }

  for (const [sentence, files] of Object.entries(SAYS)) {
    for (const file of files.split(' ')) {
      if (!read(file).replace(/\s+/g, ' ').includes(sentence))
        problems.push(`${file}: does not say "${sentence}"`);
    }
  }
  if (ONE_ENTRY.test(read('README.md')))
    problems.push('README.md: counts one HLS video as one entry');

  let documents = [];
  try {
    documents = readdirSync(join(root, 'docs'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/${name}`);
  } catch {
    problems.push('cannot list docs');
  }
  for (const file of ['README.md', ...documents]) {
    for (const { line, name } of usableRemovedNames(read(file))) {
      problems.push(`${file}:${line}: names the removed \`${name}\` as usable`);
    }
  }
  return problems;
}

function check() {
  const at = process.argv.indexOf('--root');
  const problems = checkTree(at === -1 ? ROOT : process.argv[at + 1]);
  problems.forEach((problem) => console.error(`FAIL release-docs: ${problem}`));
  console.log(problems.length ? 'FAIL release-docs' : 'PASS release-docs');
  return problems.length ? 1 : 0;
}

const GOOD_DOC = `# Title
The one configuration. Layout: ${LAYERS.join(', ')}.
Stay on the old version: \`npm install ${PIN}\`.
${Object.keys(SAYS).join('.\n')}.
`;
const GOOD_TYPES = `export interface CoreConfig {
  cache?: {
    /** a limit: { not a brace } */
    maxVideos?: number;
    chooseVictims?: (
      candidates: string[],
      request: { id: number }
    ) => string[];
  };
  keyRules?: string[];
}
export interface Other { never?: number }
`;
const GOOD_TREE = {
  'README.md': GOOD_DOC,
  'docs/architecture.md': GOOD_DOC,
  'docs/migration-rust-core.md': `${GOOD_DOC}
## Removed options
| \`delegate\` | \`cache.chooseVictims\` |
\`\`\`
# a comment in a block is not a heading
legacyJsProxy: true
\`\`\`
`,
  'docs/configuration.md': `${GOOD_DOC}\`cache.maxVideos\` \`cache.chooseVictims\` \`keyRules\`
The \`devMode\` property is refused.\n`,
  'docs/known-issues.md': GOOD_DOC,
  'docs/hls-and-ranges.md': GOOD_DOC,
  [TYPES]: GOOD_TYPES,
};

// Runs this script on a tree of these files: [exit code, what it printed].
function runOn(dir, tree) {
  rmSync(dir, { recursive: true, force: true });
  for (const [file, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  const args = [fileURLToPath(import.meta.url), '--root', dir];
  try {
    return [
      0,
      execFileSync(process.execPath, args, { stdio: 'pipe' }).toString(),
    ];
  } catch (error) {
    return [error.status, `${error.stdout}${error.stderr}`];
  }
}

function selfTest() {
  const changed = (file, from, to) => ({
    ...GOOD_TREE,
    [file]: GOOD_TREE[file].replace(from, to),
  });
  const added = (file, text) => ({
    ...GOOD_TREE,
    [file]: `${GOOD_TREE[file]}\n${text}\n`,
  });
  // [what is wrong, the tree, the problem that must be named]
  const refused = [
    [
      'REQ-34.3 a removed option in a code block',
      added('README.md', '```ts\n<Provider rustPlayback />\n```'),
      'names the removed `rustPlayback` as usable',
    ],
    [
      'REQ-34.3 a removed option offered in a sentence',
      added('docs/configuration.md', 'Pass `legacyJsProxy: true`.'),
      'names the removed `legacyJsProxy` as usable',
    ],
    [
      'REQ-34.3 a removed option after the removed section',
      added('docs/migration-rust-core.md', '## Options\n`onEvict` is called.'),
      'names the removed `onEvict` as usable',
    ],
    [
      'REQ-34.3 a removed export in another document',
      { ...GOOD_TREE, 'docs/security.md': 'Use `LFUPolicy`.' },
      'docs/security.md:1: names the removed `LFUPolicy` as usable',
    ],
    ...NAMED.map((file) => [
      `REQ-34.5 ${file} without the pin`,
      changed(file, PIN, 'the old version'),
      `${file}: does not say how to pin`,
    ]),
    ...Object.entries(SAYS).flatMap(([sentence, files]) =>
      files
        .split(' ')
        .map((file) => [
          `REQ-34.6 to 34.8 ${file} without "${sentence}"`,
          changed(file, sentence, ''),
          `${file}: does not say "${sentence}"`,
        ])
    ),
    [
      'REQ-34.7 one HLS video counted as one entry',
      added('README.md', 'One HLS video is one entry.'),
      'README.md: counts one HLS video as one entry',
    ],
    [
      'a document without the core layout',
      changed('README.md', 'rust/src/view', 'the views'),
      'README.md: the core layout does not name rust/src/view',
    ],
    [
      'a document without the one configuration',
      changed('docs/architecture.md', 'one configuration', 'settings'),
      'docs/architecture.md: does not name the one configuration',
    ],
    [
      'an option that is not listed',
      changed('docs/configuration.md', '`cache.chooseVictims`', ''),
      'the option `cache.chooseVictims` is missing',
    ],
    [
      'a top-level option that is not listed',
      changed('docs/configuration.md', '`keyRules`', ''),
      'the option `keyRules` is missing',
    ],
  ];
  const dir = mkdtempSync(join(tmpdir(), 'release-docs-'));
  const failed = [];
  try {
    const [code, out] = runOn(join(dir, 'tree'), GOOD_TREE);
    if (code !== 0) failed.push(`the good documents are refused: ${out}`);
    for (const [what, tree, problem] of refused) {
      const [status, printed] = runOn(join(dir, 'tree'), tree);
      if (status !== 1 || !printed.includes(problem))
        failed.push(`${what}: exit ${status}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  failed.forEach((what) => console.error(`FAIL self-test: ${what}`));
  console.log(
    failed.length
      ? 'FAIL release-docs self-test'
      : 'PASS release-docs self-test'
  );
  return failed.length ? 1 : 0;
}

process.exit(process.argv.includes('--self-test') ? selfTest() : check());
