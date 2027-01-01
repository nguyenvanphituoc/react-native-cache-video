// Fails when a cell script takes a call it cannot run for one it can: an
// unknown cell, none, or too many must end in exit code 2 before anything is
// built or a device is touched.
//
// Also fails when a host app's Android theme does not ask for dark status bar
// icons: both apps draw light screens, and the clock would be white on white.
//
// And when a demo screen compares the key of a cache status event, the bare
// hash, with an `explainKey` key that still has its prefix or extension.
//
//   node scripts/lint/cells-check.mjs
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ACCEPTANCE = fileURLToPath(new URL('../acceptance/', import.meta.url));
const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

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

// the React Native CLI app: the theme its manifest names
const MAIN = 'example/android/app/src/main';
const theme = read(`${MAIN}/AndroidManifest.xml`).match(
  /<application\b[^>]*android:theme="@style\/(\w+)"/
)?.[1];
const style = read(`${MAIN}/res/values/styles.xml`)
  .replace(/<!--[\s\S]*?-->/g, '')
  .match(
    new RegExp(`<style name="${theme}"[^>]*>([\\s\\S]*?)</style>`)
  )?.[1];
// `isLightTheme` keeps light icons when a DayNight theme turns dark
if (
  !/name="android:windowLightStatusBar">(true|\?attr\/isLightTheme)</.test(
    style ?? ''
  )
)
  problems.push('example: the app theme does not set dark status bar icons');

// the Expo app: prebuild writes `windowLightStatusBar` from this setting
const { expo } = JSON.parse(read('example-expo/app.json'));
if (expo.androidStatusBar?.barStyle !== 'dark-content')
  problems.push('example-expo: app.json does not set dark status bar icons');

// `<prefix>-<hash>.<extension>` from `explainKey`, cut down to the event's hash
const BARE_KEY =
  /\bkey\s*\.slice\(KEY_PREFIX\.length \+ 1\)\s*\.split\('\.'\)\[0\]/;
for (const file of [
  'example/src/components/CacheControls.tsx',
  'example-expo/src/components/CacheControls.tsx',
  'example/src/components/TimingCheck.tsx',
]) {
  if (!BARE_KEY.test(read(file)))
    problems.push(`${file}: the event key is not compared as the bare hash`);
}

problems.forEach((problem) => console.error(`FAIL cells-check: ${problem}`));
console.log(problems.length ? 'FAIL cells-check' : 'PASS cells-check');
process.exit(problems.length ? 1 : 0);
