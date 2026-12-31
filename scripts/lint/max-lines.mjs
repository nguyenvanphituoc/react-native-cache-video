// Fails when a source file is longer than 300 lines (blank lines and comment-only
// lines are not counted). One check for every language the repository owns:
// TypeScript, JavaScript, Rust, Kotlin, Objective-C(++), C headers and shell.
//
// A ratchet keeps `yarn lint` green while the long files are split: the files
// that are over the limit today are listed with their size in
// `max-lines-baseline.json`. A file in that list may not grow, a file that is
// not in it may not pass the limit, and an entry whose file is back under the
// limit (or gone) must be removed.
//
//   node scripts/lint/max-lines.mjs             check the repository
//   node scripts/lint/max-lines.mjs --update    rewrite the baseline from the tree
//   node scripts/lint/max-lines.mjs --self-test
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const BASELINE = join(ROOT, 'scripts/lint/max-lines-baseline.json');
export const LIMIT = 300;

const EXTENSIONS = /\.(ts|tsx|js|jsx|mjs|cjs|rs|kt|java|m|mm|h|sh)$/;
// Code the repository does not own, build output and generated files.
const SKIPPED = [
  /^ios\/GCDWebServer\//,
  /^\.yarn\//,
  /^(lib|build|artifacts)\//,
  /^plugin\/build\//,
  /^rust\/(target|dist)\//,
  /(^|\/)node_modules\//,
  /(^|\/)Pods\//,
  /\.d\.ts$/,
];

export function countLines(text, path) {
  const hash = /\.sh$/.test(path);
  let inBlock = false;
  let count = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    if (inBlock) {
      if (line.includes('*/')) inBlock = false;
      continue;
    }
    if (line.startsWith('//')) continue;
    if (hash && line.startsWith('#') && !line.startsWith('#!')) continue;
    if (!hash && line.startsWith('/*')) {
      if (!line.includes('*/')) inBlock = true;
      continue;
    }
    count += 1;
  }
  return count;
}

export function judge(sizes, baseline) {
  const problems = [];
  for (const [path, size] of Object.entries(sizes)) {
    if (size <= LIMIT) continue;
    const allowed = baseline[path];
    if (allowed === undefined) problems.push(`${path}: ${size} lines, over the limit of ${LIMIT}`);
    else if (size > allowed) problems.push(`${path}: grew from ${allowed} to ${size} lines; it is over the limit of ${LIMIT} and may not grow`);
  }
  for (const path of Object.keys(baseline)) {
    if (sizes[path] === undefined || sizes[path] <= LIMIT) {
      problems.push(`${path}: is within the limit (or gone); remove it from max-lines-baseline.json (node scripts/lint/max-lines.mjs --update)`);
    }
  }
  return problems;
}

function sizesOfTree() {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: ROOT,
    maxBuffer: 64 * 1024 * 1024,
  })
    .toString()
    .split('\0')
    .filter(Boolean);
  const sizes = {};
  for (const path of listed) {
    if (!EXTENSIONS.test(path) || SKIPPED.some((pattern) => pattern.test(path))) continue;
    if (!existsSync(join(ROOT, path))) continue;
    sizes[path] = countLines(readFileSync(join(ROOT, path), 'utf8'), path);
  }
  return sizes;
}

const arg = process.argv[2];

if (arg === '--self-test') {
  const long = Array.from({ length: LIMIT + 1 }, () => 'x();').join('\n');
  const padded = `// c\n\n/* a\n b */\n${Array.from({ length: LIMIT }, () => 'x();').join('\n')}\n`;
  const checks = [
    [countLines(padded, 'a.ts') === LIMIT, 'blank and comment lines are not counted'],
    [countLines('#!/bin/sh\n# note\necho 1\n', 'a.sh') === 2, 'shell comments are not counted, the shebang is'],
    [judge({ 'a.ts': countLines(long, 'a.ts') }, {}).length === 1, 'a new file over the limit is refused'],
    [judge({ 'a.ts': 400 }, { 'a.ts': 400 }).length === 0, 'a file at its baseline passes'],
    [judge({ 'a.ts': 401 }, { 'a.ts': 400 }).length === 1, 'a file over its baseline is refused'],
    [judge({ 'a.ts': 250 }, { 'a.ts': 400 }).length === 1, 'a stale baseline entry is refused'],
    [judge({}, { 'a.ts': 400 }).length === 1, 'a baseline entry for a file that is gone is refused'],
    [judge({ 'a.ts': 300 }, {}).length === 0, 'a file exactly at the limit passes'],
  ];
  const failed = checks.filter(([ok]) => !ok);
  failed.forEach(([, what]) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL max-lines self-test' : 'PASS max-lines self-test');
  process.exit(failed.length ? 1 : 0);
}

const sizes = sizesOfTree();

if (arg === '--update') {
  const baseline = {};
  for (const path of Object.keys(sizes).sort()) if (sizes[path] > LIMIT) baseline[path] = sizes[path];
  writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
  console.log(`baseline written: ${Object.keys(baseline).length} files over ${LIMIT} lines`);
  process.exit(0);
}

const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
const problems = judge(sizes, baseline);
problems.forEach((p) => console.error(`FAIL max-lines: ${p}`));
const remaining = Object.keys(baseline).length;
console.log(problems.length ? 'FAIL max-lines' : `PASS max-lines (${remaining} files still over ${LIMIT}, tracked in the baseline)`);
process.exit(problems.length ? 1 : 0);
