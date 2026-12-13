// Fails when a relative link in a tracked Markdown file points to a file that
// does not exist, or to a heading that the file does not have.
//
//   node scripts/lint/doc-links.mjs          check the repository
//   node scripts/lint/doc-links.mjs --self-test
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
// Not checked: dependencies, vendored code, and reports or plans that are history.
const SKIP = [
  /(^|\/)node_modules\//,
  /^\.yarn\//,
  /^ios\/GCDWebServer\//,
  /^docs\/baseline\//,
  /^docs\/planning\/v1\//,
  // issue and pull request templates: their links resolve from the repository root on GitHub
  /^\.github\/(ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|pull_request_template)/,
];

export function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

export function anchorsOf(text) {
  const out = new Set();
  const seen = new Map();
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const match = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!match) continue;
    const base = slug(match[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'));
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n === 0 ? base : `${base}-${n}`);
  }
  return out;
}

export function linksOf(text) {
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const bare = line.replace(/`[^`]*`/g, '');
    for (const m of bare.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) out.push(m[1]);
  }
  return out;
}

// `read(path)` gives the text of a file or undefined when it does not exist.
export function problemsIn(path, text, read) {
  const problems = [];
  for (const link of linksOf(text)) {
    if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(link)) continue;
    const [target, anchor] = link.split('#');
    const file = target === '' ? path : join(dirname(path), decodeURI(target)).split(sep).join('/');
    const body = read(file);
    if (body === undefined) {
      problems.push(`${path}: ${link} points to a missing file`);
    } else if (anchor && /\.md$/.test(file) && body !== null && !anchorsOf(body).has(anchor.toLowerCase())) {
      problems.push(`${path}: ${link} points to a missing heading`);
    }
  }
  return problems;
}

if (process.argv[2] === '--self-test') {
  const files = {
    'README.md': '# Title\n\n## Use it\n',
    'docs/a.md': '# A\n\n## Two words\n',
  };
  // a directory answers null: it exists and has no headings to check
  const read = (p) => (p in files ? files[p] : p === 'docs' || p === 'example' ? null : undefined);
  const checks = [
    [problemsIn('docs/b.md', '[x](a.md)', read).length === 0, 'a link to an existing file passes'],
    [problemsIn('docs/b.md', '[x](gone.md)', read).length === 1, 'a link to a missing file is refused'],
    [problemsIn('docs/b.md', '[x](../README.md#use-it)', read).length === 0, 'a link to an existing heading passes'],
    [problemsIn('docs/b.md', '[x](../README.md#nope)', read).length === 1, 'a link to a missing heading is refused'],
    [problemsIn('docs/b.md', '[x](a.md#two-words)', read).length === 0, 'a heading with two words is slugged'],
    [problemsIn('docs/b.md', '[x](https://example.com/x.md)', read).length === 0, 'an address is not checked'],
    [problemsIn('docs/a.md', '[x](#two-words)', read).length === 0, 'an anchor in the same file passes'],
    [problemsIn('docs/b.md', '[x](../example)', read).length === 0, 'a link to a folder passes'],
    [problemsIn('docs/b.md', '```\n[x](gone.md)\n```', read).length === 0, 'a link in a code block is not checked'],
  ];
  const failed = checks.filter(([ok]) => !ok);
  failed.forEach(([, what]) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL doc-links self-test' : 'PASS doc-links self-test');
  process.exit(failed.length ? 1 : 0);
}

const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((path) => path && !SKIP.some((pattern) => pattern.test(path)));
const cache = new Map();
const read = (path) => {
  if (!cache.has(path)) {
    const full = resolve(ROOT, path);
    if (!full.startsWith(ROOT) || !existsSync(full)) cache.set(path, undefined);
    else cache.set(path, statSync(full).isDirectory() ? null : readFileSync(full, 'utf8'));
  }
  return cache.get(path);
};
const found = [];
for (const path of tracked) {
  if (read(path) === undefined) continue; // tracked but deleted in the working tree
  found.push(...problemsIn(relative(ROOT, resolve(ROOT, path)).split(sep).join('/'), read(path), read));
}
found.forEach((line) => console.error(`FAIL ${line}`));
console.log(found.length ? `FAIL doc-links: ${found.length} problem(s)` : `PASS doc-links (${tracked.length} files)`);
process.exit(found.length ? 1 : 0);
