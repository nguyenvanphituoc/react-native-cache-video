// Fails when the Rust core is not laid out as model, view, controller and the
// foreign-function adapter (`ffi`), or when a layer names one it may not know.
// Dependencies point one way: ffi -> controller -> view -> model.
//
//   node scripts/lint/rust-mvc.mjs              check rust/src
//   node scripts/lint/rust-mvc.mjs --self-test
//
// `--src <folder>` names another source folder to check.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SOURCES = join(ROOT, 'rust/src');

const LAYERS = ['model', 'view', 'controller', 'ffi'];
// What a layer may name right under the crate root; `ffi` may name anything.
// A path through a re-export of the root (`crate::log`) hides the layer it
// reaches, so it is refused too.
const KNOWS = {
  model: ['model'],
  view: ['model', 'view'],
  controller: ['model', 'view', 'controller', 'INVALID_ARGUMENT', 'NO_SERVER'],
};

const TOKEN =
  /(\/\/[^\n]*|\s+)|(\/\*)|((?:b|c)?r(#*)"[\s\S]*?"\4|(?:b|c)?"(?:\\[\s\S]|[^"\\])*")|(b?'(?:\\.[^']*|[^'\\\n])')|((?:r#)?[A-Za-z_]\w*|::|[\s\S])/y;

// The words and signs of a source file; comments are gone and the text of a
// string is not looked at.
export function tokens(text) {
  const out = [];
  let line = 1;
  let at = 0;
  const passed = (end) => {
    line += text.slice(at, end).split('\n').length - 1;
    at = end;
  };
  while (at < text.length) {
    TOKEN.lastIndex = at;
    const [all, , comment, string, , character, word] = TOKEN.exec(text);
    if (comment) {
      // Block comments nest.
      const edge = /\/\*|\*\//g;
      edge.lastIndex = at + 2;
      let depth = 1;
      let found;
      while (depth > 0 && (found = edge.exec(text))) depth += found[0] === '/*' ? 1 : -1;
      passed(depth === 0 ? edge.lastIndex : text.length);
      continue;
    }
    if (string) out.push({ word: '"', line });
    else if (character) out.push({ word: "'", line });
    else if (word) out.push({ word, line });
    passed(at + all.length);
  }
  return out;
}

const isName = (token) => token !== undefined && /^(r#)?[A-Za-z_]/.test(token.word);

// The paths of one `use` tree that starts at `at`: [paths, the token after it].
function useTree(list, at, front) {
  const path = [...front];
  while (at < list.length) {
    const { word } = list[at];
    if (word === '{') {
      const paths = [];
      at += 1;
      while (at < list.length && list[at].word !== '}') {
        const [more, next] = useTree(list, at, path);
        paths.push(...more);
        at = list[next]?.word === ',' ? next + 1 : next;
      }
      return [paths, at + 1];
    }
    if (word === 'as') return [[path], at + 2];
    if (word === ';' || word === ',' || word === '}') break;
    if (word !== '::') path.push(word);
    at += 1;
  }
  return [[path], at];
}

// Every path the file names, with the module it is named from.
export function pathsOf(list, module) {
  const found = [];
  const inline = [];
  let depth = 0;
  for (let at = 0; at < list.length; at += 1) {
    const { word, line } = list[at];
    const here = () => [...module, ...inline.map((one) => one.name)];
    if (word === 'mod' && list[at + 2]?.word === '{') inline.push({ name: list[at + 1].word, depth: depth + 1 });
    if (word === '{') depth += 1;
    if (word === '}') {
      if (inline.at(-1)?.depth === depth) inline.pop();
      depth -= 1;
    }
    if (word === 'use' && list[at + 1]?.word !== '<') {
      const [paths, next] = useTree(list, at + 1, []);
      for (const path of paths) found.push({ path: path[0] === '' ? path.slice(1) : path, from: here(), line });
      at = next - 1;
      continue;
    }
    if (!isName(list[at]) || list[at - 1]?.word === '::') continue;
    // `pub(crate)` and `pub(super)` are a visibility, not a path.
    if (list[at - 1]?.word === '(' && list[at - 2]?.word === 'pub') continue;
    const path = [word];
    while (list[at + 1]?.word === '::' && isName(list[at + 2])) {
      path.push(list[at + 2].word);
      at += 2;
    }
    if (path.length > 1) found.push({ path, from: here(), line });
  }
  return found;
}

// Where `path` leads under the crate root, or null for another crate or a name
// of the module itself.
function target(path, from) {
  if (path[0] === 'crate') return path.slice(1);
  let up = 0;
  while (path[up] === 'super') up += 1;
  return up ? [...from.slice(0, Math.max(from.length - up, 0)), ...path.slice(up)] : null;
}

export function checkFile(file, text) {
  const module = file.replace(/(\/mod)?\.rs$/, '').split('/');
  const layer = module[0];
  if (!KNOWS[layer]) return [];
  const list = tokens(text);
  const problems = [];
  const add = (line, what) => problems.push(`${file}:${line}: ${what}`);
  for (const { path, from, line } of pathsOf(list, module)) {
    const under = target(path, from);
    if (under !== null) {
      if (!KNOWS[layer].includes(under[0])) add(line, `${layer} names crate::${under.join('::')}`);
    } else if (layer === 'model' && path[0] === 'jni') {
      add(line, `model names ${path.join('::')}`);
    } else if (layer === 'model' && /^(hyper|http)$/.test(path[0]) && path.includes('Response')) {
      add(line, `model names ${path.join('::')}`);
    }
  }
  if (layer === 'model') {
    list.forEach(({ word, line }, at) => {
      if (word === 'c_char' || word === 'no_mangle') add(line, `model names ${word}`);
      if (word === 'extern' && list[at + 1]?.word === '"') add(line, 'model declares a foreign interface');
    });
  }
  return problems;
}

function declaredModules(text) {
  const list = tokens(text);
  let depth = 0;
  const names = new Set();
  list.forEach(({ word }, at) => {
    if (word === '{') depth += 1;
    if (word === '}') depth -= 1;
    if (word === 'mod' && depth === 0 && list[at + 2]?.word === ';') names.add(list[at + 1].word);
  });
  return names;
}

export function check(folder) {
  const files = existsSync(folder)
    ? readdirSync(folder, { recursive: true })
        .map((file) => file.split(sep).join('/'))
        .filter((file) => file.endsWith('.rs'))
        .sort()
    : [];
  const problems = [];
  const read = (file) => readFileSync(join(folder, file), 'utf8');
  const root = files.includes('lib.rs') ? declaredModules(read('lib.rs')) : new Set();
  for (const layer of LAYERS) {
    if (!files.some((file) => file.startsWith(`${layer}/`))) problems.push(`there is no ${layer} folder`);
    else if (!root.has(layer)) problems.push(`lib.rs does not declare \`mod ${layer};\``);
  }
  for (const file of files) {
    if (file === 'lib.rs') continue;
    if (!LAYERS.includes(file.split('/')[0]) || !file.includes('/')) {
      problems.push(`${file}: is outside ${LAYERS.join(', ')}`);
      continue;
    }
    problems.push(...checkFile(file, read(file)));
  }
  return problems;
}

const GOOD = {
  'lib.rs': 'mod controller;\nmod ffi;\nmod model;\nmod view;\n',
  'model/mod.rs': [
    '//! Never `use crate::view` here: /* crate::controller /* nested */ */',
    "pub fn quote<'a>(text: &'a str) -> (char, &'a str) { ('\"', text) }",
    'pub const NOTE: &str = "use crate::view; extern c_char";',
    'pub const RAW: &str = r#"use jni::JNIEnv; "crate::ffi""#;',
    'use hyper::StatusCode;',
    'use crate::{model::quote as other};',
    '#[cfg(test)]\nmod tests {\n    use super::*;\n}',
  ].join('\n'),
  'view/mod.rs': 'use crate::model::quote;\nuse hyper::Response;\n',
  'controller/mod.rs': 'use crate::{model::quote, view, INVALID_ARGUMENT};\n',
  'ffi/mod.rs': 'use crate::controller;\nuse jni::JNIEnv;\nuse std::ffi::c_char;\n#[no_mangle]\npub extern "C" fn f() {}\n',
};

// Writes `files` to a folder and runs this script on it: [exit code, output].
function runOn(files) {
  const folder = mkdtempSync(join(tmpdir(), 'rust-mvc-'));
  try {
    for (const [file, text] of Object.entries(files)) {
      if (text === null) continue;
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), text);
    }
    const args = [fileURLToPath(import.meta.url), '--src', folder];
    try {
      return [0, execFileSync(process.execPath, args, { stdio: 'pipe' }).toString()];
    } catch (error) {
      return [error.status, `${error.stdout}${error.stderr}`];
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function selfTest() {
  const added = (file, line) => ({ [file]: `${GOOD[file] ?? ''}\n${line}\n` });
  // [what is wrong, the files that differ, the problem that must be named]
  const refused = [
    ['REQ-5.3 a file directly in the source folder', { 'stray.rs': '' }, 'stray.rs: is outside'],
    ['a file in a fifth folder', { 'helpers/a.rs': '' }, 'helpers/a.rs: is outside'],
    ['REQ-5.5 no model folder', { 'model/mod.rs': null }, 'there is no model folder'],
    ['a layer the crate root does not declare', { 'lib.rs': 'mod controller;\nmod ffi;\nmod model;\n' }, 'lib.rs does not declare `mod view;`'],
    ['REQ-6.2 a nested group', added('model/a.rs', 'use crate::{model::quote, {view::Body}};'), 'model names crate::view::Body'],
    ['REQ-6.3 jni in the model', added('model/a.rs', 'use jni::JNIEnv;'), 'model names jni::JNIEnv'],
    ['REQ-6.3 c_char in the model', added('model/a.rs', 'fn f(_: *const std::ffi::c_char) {}'), 'model names c_char'],
    ['REQ-6.5 inside an Android block', added('model/a.rs', '#[cfg(target_os = "android")]\nmod droid {\n    fn f() { crate::view::go() }\n}'), 'model names crate::view::go'],
    ['a way up with super', added('model/a.rs', 'use super::super::controller;'), 'model names crate::controller'],
    ['a re-export of the root', added('model/a.rs', 'use crate::log;'), 'model names crate::log'],
    ['a glob of the root', added('model/a.rs', 'use crate::*;'), 'model names crate::*'],
    ['a response in the model', added('model/a.rs', 'use hyper::{HeaderMap, Response};'), 'model names hyper::Response'],
    ['a foreign function in the model', added('model/a.rs', 'extern "C" { fn f(); }'), 'model declares a foreign interface'],
    ['a view that names a controller', added('view/a.rs', 'use crate::controller;'), 'view names crate::controller'],
    ['a controller that names ffi', added('controller/a.rs', 'fn f() { crate::ffi::go() }'), 'controller names crate::ffi::go'],
  ];
  const failed = [];
  const [code, out] = runOn(GOOD);
  if (code !== 0) failed.push(`the good tree is refused: ${out}`);
  for (const [what, files, problem] of refused) {
    const [status, printed] = runOn({ ...GOOD, ...files });
    if (status !== 1 || !printed.includes(problem)) failed.push(`${what}: exit ${status}`);
  }
  failed.forEach((what) => console.error(`FAIL self-test: ${what}`));
  console.log(failed.length ? 'FAIL rust-mvc self-test' : 'PASS rust-mvc self-test');
  return failed.length ? 1 : 0;
}

function main() {
  const at = process.argv.indexOf('--src');
  const folder = at === -1 ? SOURCES : process.argv[at + 1];
  const problems = check(folder);
  problems.forEach((problem) => console.error(`FAIL rust-mvc: ${problem}`));
  console.log(problems.length ? 'FAIL rust-mvc' : `PASS rust-mvc (${relative(ROOT, folder) || folder})`);
  return problems.length ? 1 : 0;
}

process.exit(process.argv.includes('--self-test') ? selfTest() : main());
