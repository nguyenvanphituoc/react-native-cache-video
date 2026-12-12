// Fails when a file outside `src/Libs/` reaches the raw native module: an
// import of `Libs/nativeProxy` or of `NativeCacheVideoHttpProxy`, a lookup of
// `CacheVideoHttpProxy` in the module registry, or a deep import into `src/`
// from a host app. Apps and the application layer use `CacheManager`, the
// provider and the hooks.
//
//   node scripts/lint/native-seam.mjs          check the repository
//   node scripts/lint/native-seam.mjs --self-test
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const SKIP = new Set(['node_modules', 'lib', 'build', 'Pods', '.git', 'plugin', 'artifacts']);
// Allowed to name the module: the library's own seam, its codegen spec, its
// mock, its tests, and the bad-values probe that calls the native layer on purpose.
const ALLOWED = [
  /^src\/Libs\//,
  /^src\/NativeCacheVideoHttpProxy\.ts$/,
  /^src\/__mock__\//,
  /^src\/__tests__\//,
  /^example\/src\/components\/BadValues\.ts$/,
];

const RULES = [
  [/from\s+['"][^'"]*\/nativeProxy['"]|require\(['"][^'"]*\/nativeProxy['"]\)/, 'imports the native seam (Libs/nativeProxy)'],
  [/from\s+['"][^'"]*NativeCacheVideoHttpProxy['"]|require\(['"][^'"]*NativeCacheVideoHttpProxy['"]\)/, 'imports the TurboModule spec'],
  [/TurboModuleRegistry\.(get|getEnforcing)[^(]*\(\s*['"]CacheVideoHttpProxy['"]/, 'looks the native module up in the registry'],
  [/NativeModules\.CacheVideoHttpProxy/, 'reads NativeModules.CacheVideoHttpProxy'],
  [/from\s+['"](\.\.\/)+src\//, 'deep-imports library source from an app'],
];

export function problemsIn(path, text) {
  if (ALLOWED.some((pattern) => pattern.test(path))) return [];
  return RULES.filter(([pattern]) => pattern.test(text)).map(([, what]) => `${path}: ${what}`);
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(ts|tsx|js|jsx)$/.test(name) && !name.endsWith('.d.ts')) yield path;
  }
}

if (process.argv[2] === '--self-test') {
  const bad = "import { CacheVideoHttpProxy } from '../Libs/nativeProxy';";
  const fine = "import { useProxyCacheManager } from 'react-native-cache-video';";
  const registry = "TurboModuleRegistry.get<Spec>('CacheVideoHttpProxy')";
  const checks = [
    [problemsIn('src/ProxyCacheManager.ts', bad).length === 1, 'application layer importing the seam is refused'],
    [problemsIn('src/Libs/rustCore.ts', bad).length === 0, 'the Libs folder may import the seam'],
    [problemsIn('example/src/App.tsx', registry).length === 1, 'an app looking the module up is refused'],
    [problemsIn('example/src/components/BadValues.ts', registry).length === 0, 'the bad-values probe is allowed'],
    [problemsIn('example/src/App.tsx', fine).length === 0, 'an app using the public API passes'],
    [problemsIn('example/src/A.tsx', "import x from '../../../src/Libs/a';").length === 1, 'a deep import from an app is refused'],
  ];
  const failed = checks.filter(([ok]) => !ok);
  failed.forEach(([, what]) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL native-seam self-test' : 'PASS native-seam self-test');
  process.exit(failed.length ? 1 : 0);
}

const found = [];
for (const dir of ['src', 'example/src', 'example-expo/src']) {
  for (const path of files(join(ROOT, dir))) {
    found.push(...problemsIn(relative(ROOT, path).split(sep).join('/'), readFileSync(path, 'utf8')));
  }
}
found.forEach((line) => console.error(`FAIL ${line}`));
console.log(found.length ? `FAIL native-seam: ${found.length} problem(s)` : 'PASS native-seam');
process.exit(found.length ? 1 : 0);
