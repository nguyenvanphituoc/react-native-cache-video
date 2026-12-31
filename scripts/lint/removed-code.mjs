// Fails when code the Rust-only release removed is still here, or when a test
// file was removed without saying what replaces it.
//
//   node scripts/lint/removed-code.mjs js      the JavaScript proxy and its
//       storage, policy and prefetch code: no file, export or host-app import
//   node scripts/lint/removed-code.mjs tests   every removed test file has a
//       row in docs/baseline/rust-only-1.0-test-mapping.md
//   node scripts/lint/removed-code.mjs --self-test
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const MAPPING = 'docs/baseline/rust-only-1.0-test-mapping.md';

// - MARK: js
// Paths without extension; one ending in `/` is a whole folder.
const REMOVED_PATHS = [
  'src/Libs/httpProxy',
  'src/Libs/session',
  'src/Libs/fileSystem',
  'src/Libs/verifiedWrite',
  'src/Libs/pinGenerationGuard',
  'src/Libs/index',
  'src/Provider/',
  'src/user-defined-guard/',
  'src/Utils/cacheKeyPolicy',
  'src/CacheManagerParts/registry',
  'src/CacheManagerParts/hlsRegistry',
  'src/CacheManagerParts/originHelpers',
  'src/CacheManagerParts/playlistHandler',
  'src/CacheManagerParts/segmentHandler',
  'src/CacheManagerParts/requestHandlers',
  'src/types/cacheAsset',
  'src/types/transport',
];

const REMOVED_NAMES = [
  'BridgeServer',
  'HttpProxy',
  'SimpleSessionProvider',
  'FileSystemManager',
  'CacheFileRepository',
  'FreePolicy',
  'LFUPolicy',
  'LFUSizePolicy',
  'MemoryCacheProvider',
  'PreCacheProvider',
  'PrefetchWindow',
  'isMemoryCachePolicyInterface',
  'setDefaultCacheKeyPolicy',
  'keyFor',
  'filePathFor',
  'getCachedFile',
  'enableMemoryCache',
  'setMemoryCacheDelegate',
];

const HOST_DIRS = ['example/', 'example-expo/'];
const CODE = /\.(ts|tsx|js|jsx|mjs|cjs)$/;
const TEST = /(^|\/)(__tests__|__mock__|__mocks__|__fixtures__)\/|\.test\.\w+$/;

// Comments go, strings stay: a removed name in a comment exports nothing.
const withoutComments = (text) =>
  text.replace(
    /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_all, string) => string ?? ''
  );

const specifiersIn = (code) =>
  [...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)].map(
    (match) => match[1]
  );

// The library file a specifier written in `file` names, if it can name one.
function targetOf(file, specifier) {
  if (specifier.startsWith('.')) {
    return posix.join(posix.dirname(file), specifier);
  }
  const deep = /^react-native-cache-video\/(?:src|lib\/\w+(?:\/src)?)\/(.+)$/.exec(specifier);
  return deep ? `src/${deep[1]}` : undefined;
}

const isRemoved = (path) => {
  const bare = path.replace(/(\.d)?\.(ts|tsx|js|jsx)$/, '');
  return REMOVED_PATHS.some((removed) =>
    removed.endsWith('/') ? `${bare}/`.startsWith(removed) : bare === removed
  );
};

/** `tree`: repository path -> text, of the library sources and the host apps. */
export function jsProblems(tree) {
  const found = [];
  for (const [path, text] of tree) {
    const host = HOST_DIRS.some((dir) => path.startsWith(dir));
    if (!CODE.test(path) || (!host && (!path.startsWith('src/') || TEST.test(path)))) {
      continue;
    }
    if (isRemoved(path)) {
      found.push(`${path}: a removed file is back`);
      continue;
    }
    const code = withoutComments(text);
    for (const specifier of specifiersIn(code)) {
      const target = targetOf(path, specifier);
      if (target && isRemoved(target)) {
        found.push(`${path}: imports the removed ${specifier}`);
      }
    }
    if (!host) {
      for (const name of REMOVED_NAMES) {
        if (new RegExp(`\\b${name}\\b`).test(code)) {
          found.push(`${path}: still names ${name}`);
        }
      }
    }
  }
  return found;
}

// - MARK: tests
// The test files there were before the removal.
const UNIT = `
  android-streamed-download-integration android-streamed-download.cancel android-streamed-download.stream
  bridge-dispatch-refusal cache-key-policy.default-policy cache-key-policy.derivation cache-name-fixtures
  content-range.fallback-eviction content-range.media-hls core-bridge.app-state core-bridge.eviction-log
  core-bridge.typed-calls core-config.configuration core-config.origin-headers core-config.protect
  core-default.engine core-default.provider core-mp4-route core-only-data-path core-only-public-calls
  core-only-use-video.tsx core-removed-options eviction-download-guard full-lifecycle.origin-listener
  full-lifecycle.prefetch-playback full-lifecycle.prefetch-ranged full-lifecycle.remove-offline
  full-lifecycle.rotation-evict hls-ingest-prefetch-forwarder hls-ingest.playlist hls-ingest.segment
  http-proxy index.tsx issue-5-incomplete-file issue-6-late-subscriber issue-8-fallback-reasons
  media-origin-status memory-cache-policy-guard native-cache-video-http-proxy-mock one-config.import
  one-config.no-provider.tsx one-config.removed.tsx open-range pin-cancel-guard pin-cancel-regression
  pin-cancel-remove pin-cancel-verified-write.headers-status pin-cancel-verified-write.write-temp
  playlist-origin-status port-retry prefetch-map-byterange prefetch-window.bug3-integration
  prefetch-window.bug3-register prefetch-window.bug3-segments prefetch-window.hls-asset
  prefetch-window.set-window prefetch-window.teardown-descent provider-config provider-rerender.tsx
  proxy-refusals-integration react-native-url read-eviction readiness-api registry-eviction.evict
  registry-eviction.registry release-cleartext review-fixes rust-bookkeeping
  rust-index-modes.in-scope-registry rust-index-modes.option-startup rust-index.calls
  rust-index.events-downloads rust-lifecycle rust-secret rust-shared-cache rust-status rust-switch
  safe-file-names serve-guard server-start signature-rotation stop-check timing-check url
  verified-cache-writes`;

export const TESTS_BEFORE = [
  ...UNIT.trim()
    .split(/\s+/)
    .map((name) =>
      name.endsWith('.tsx')
        ? `src/__tests__/${name.slice(0, -4)}.test.tsx`
        : `src/__tests__/${name}.test.ts`
    ),
  'src/Hooks/usePrefetch.test.ts',
  'plugin/__tests__/plugin.test.ts',
];

const ticked = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

// Table rows whose first cell starts with a test file: `file` | replacement.
function rowsIn(mapping) {
  return mapping
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .filter((cells) => /^`[^`]+\.(test\.tsx?|rs)`/.test(cells[1] ?? ''))
    .map((cells) => ({ test: ticked(cells[1])[0], by: cells[2] ?? '' }));
}

/** `exists`: whether a repository path is a file now. */
export function testProblems(mapping, exists, before = TESTS_BEFORE) {
  const rows = rowsIn(mapping);
  const found = [];
  for (const { test, by } of rows) {
    const replacements = ticked(by).filter((name) => /\.(test\.tsx?|rs)$/.test(name));
    for (const replacement of replacements) {
      if (!exists(replacement)) {
        found.push(`${test}: names ${replacement}, which does not exist`);
      }
    }
    if (replacements.length === 0 && !/^none: \S/.test(by)) {
      found.push(`${test}: names no replacement test and no reason ("none: why")`);
    }
  }
  for (const test of before) {
    if (!exists(test) && !rows.some((row) => row.test === test)) {
      found.push(`${test}: removed with no row in ${MAPPING}`);
    }
  }
  return found;
}

// - MARK: run
function* files(dir) {
  const skip = new Set(['node_modules', 'lib', 'build', 'Pods', '.git', '.expo', 'artifacts', 'ios', 'android', 'vendor']);
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (CODE.test(name)) yield path;
  }
}

function repositoryTree() {
  const tree = new Map();
  for (const dir of ['src', 'example', 'example-expo']) {
    for (const path of files(join(ROOT, dir))) {
      tree.set(relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8'));
    }
  }
  return tree;
}

function selfTest() {
  const js = (path, text) => jsProblems(new Map([[path, text]])).length;
  const present = new Set(['src/__tests__/a.test.ts', 'rust/tests/b.rs']);
  const tests = (mapping, before = ['src/__tests__/gone.test.ts']) =>
    testProblems(mapping, (path) => present.has(path), before).length;
  const row = (by) => `| \`src/__tests__/gone.test.ts\` | ${by} |`;
  const checks = [
    [js('src/index.tsx', "export { BridgeServer } from './elsewhere';") === 1, 'a removed name kept as a re-export is refused'],
    [js('src/index.tsx', "export * from './Libs/session';") === 1, 'a re-export of a removed file is refused'],
    [js('src/Provider/index.ts', '') === 1, 'a removed file that is back is refused'],
    [js('example/src/App.tsx', "import x from '../../src/Libs/session';") === 1, 'a host app importing a removed file is refused'],
    [js('example-expo/src/App.tsx', "const p = require('react-native-cache-video/src/Provider');") === 1, 'a host app importing a removed folder is refused'],
    [js('docs/migration-rust-core.md', '`FreePolicy` and `BridgeServer` were removed.') === 0, 'the migration guide may name removed code'],
    [js('src/a.ts', "// BridgeServer is gone\nconst u = 'http://x';") === 0, 'a comment may name removed code'],
    [js('src/a.ts', 'lookup(rustPrefetchWindow, getCachedFileAsync)') === 0, 'a longer name is another name'],
    [tests(row('`src/__tests__/a.test.ts`, `rust/tests/b.rs`')) === 0, 'two replacements that exist pass'],
    [tests(row('`src/__tests__/a.test.ts`, `rust/tests/none.rs`')) === 1, 'a replacement that does not exist is refused'],
    [tests(row('none: the feature was removed')) === 0, 'a reason passes'],
    [tests(row('none:')) === 1, 'an empty reason is refused'],
    [tests('') === 1, 'a test removed with no row is refused'],
    [tests('', ['src/__tests__/a.test.ts']) === 0, 'a test that is still there needs no row'],
  ];
  const failed = checks.filter(([ok]) => !ok);
  failed.forEach(([, what]) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL removed-code self-test' : 'PASS removed-code self-test');
  return failed.length ? 1 : 0;
}

const MODES = {
  js: () => jsProblems(repositoryTree()),
  tests: () => {
    const mapping = join(ROOT, MAPPING);
    const text = existsSync(mapping) ? readFileSync(mapping, 'utf8') : '';
    return testProblems(text, (path) => existsSync(join(ROOT, path)));
  },
};

const mode = process.argv[2];
if (mode === '--self-test') {
  process.exit(selfTest());
}
if (!Object.hasOwn(MODES, mode ?? '')) {
  console.error('usage: removed-code.mjs js | tests | --self-test');
  process.exit(2);
}
const found = MODES[mode]();
found.forEach((line) => console.error(`FAIL ${line}`));
console.log(found.length ? `FAIL removed-code ${mode}: ${found.length} problem(s)` : `PASS removed-code ${mode}`);
process.exit(found.length ? 1 : 0);
