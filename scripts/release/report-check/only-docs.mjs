export const GAIN =
  /\b(faster|quicker|speed(s|ed)?[ -]?ups?|improv\w*|gains?|better|lower (latency|memory)|reduc\w*|outperform\w*|more efficient)\b/i;
export const REFUSAL =
  /\b(no|not|never|nor|none|without|cannot|neither|n't|unless|whether|if)\b/i;
export const FIGURE = /\d+(\.\d+)?\s?(ms|MB|MiB|%|s\b|segments\/s|MB\/s)/;

export function sentencesOf(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[.!?])\s+|\n\s*\n|\n(?=\s*[-*|#>])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function gainClaims(name, text) {
  return sentencesOf(text)
    .filter(
      (sentence) =>
        GAIN.test(sentence) && !REFUSAL.test(sentence) && !FIGURE.test(sentence)
    )
    .map(
      (sentence) =>
        `${name}: claims an improvement with no measured figure: "${sentence.slice(
          0,
          100
        )}"`
    );
}

export const ONLY_BEGIN = '<!-- rust-only:start -->';
export const ONLY_END = '<!-- rust-only:end -->';
export const REMOVED_OPTIONS = [
  'delegate',
  'urlKeyExtractor',
  'onAccess',
  'onEvict',
];
export const REPLACEMENTS = [
  'chooseVictims',
  'keyRules',
  'onAccessBatch',
  'legacyJsProxy',
  'OPTION_REMOVED',
];

export function checkOnlyScope(name, text, whole = false) {
  const problems = [];
  let block = text;
  let before = '';
  if (!whole) {
    const start = text.indexOf(ONLY_BEGIN);
    const end = text.indexOf(ONLY_END);
    if (start < 0 || end < start) {
      return [`${name}: no statement between ${ONLY_BEGIN} and ${ONLY_END}`];
    }
    block = text.slice(start + ONLY_BEGIN.length, end);
    before = text.slice(0, start);
  }
  const at = (pattern) => block.search(pattern);
  const def = at(/Rust core is the default engine/i);
  const removed = at(/OPTION_REMOVED/);
  if (def < 0) {
    problems.push(
      `${name}: does not say that the Rust core is the default engine`
    );
  }
  for (const option of REMOVED_OPTIONS) {
    if (!block.includes(`\`${option}\``)) {
      problems.push(`${name}: does not name the removed option ${option}`);
    }
  }
  for (const replacement of REPLACEMENTS) {
    if (!block.includes(replacement)) {
      problems.push(`${name}: does not name ${replacement}`);
    }
  }
  if (
    !(
      /(without|no) `config`[^.]*Rust core/i.test(block) &&
      /provider/i.test(block)
    ) ||
    /(without|no) `config`[^.]*still serves with the JavaScript proxy/i.test(
      block
    )
  ) {
    problems.push(
      `${name}: does not state the provider default (a provider with no \`config\` runs the Rust core)`
    );
  }
  if (!block.includes('cache.protect')) {
    problems.push(`${name}: does not name cache.protect`);
  }
  if (!/not measured/i.test(block)) {
    problems.push(`${name}: does not say what was not measured`);
  } else if (
    !(/oldest supported/i.test(block) && /real phones?/i.test(block))
  ) {
    problems.push(
      `${name}: does not name the oldest supported systems and real phones as not measured`
    );
  }
  if (def >= 0 && removed >= 0 && def > removed) {
    problems.push(
      `${name}: the removed options come before the default engine`
    );
  }
  const claim = block.search(new RegExp(GAIN.source, 'i'));
  if (
    claim >= 0 &&
    !REFUSAL.test(block.slice(Math.max(0, claim - 80), claim + 80)) &&
    (def > claim || removed > claim)
  ) {
    problems.push(
      `${name}: a claim of improvement comes before the default and the removed options`
    );
  }
  if (!whole && gainClaims(name, before).length > 0) {
    problems.push(
      `${name}: a claim of improvement comes before the statement of the default engine`
    );
  }
  problems.push(...gainClaims(name, block));
  return problems;
}

export function checkOnlyDocs({ readme, changelog, rust, migration }) {
  const [, newest = ''] = changelog.split(/^##\s/m);
  const problems = [
    ...checkOnlyScope('README.md', readme),
    ...checkOnlyScope(
      'CHANGELOG.md',
      changelog.includes(ONLY_BEGIN) ? changelog : newest
    ),
    ...checkOnlyScope('rust/README.md', rust),
    ...checkOnlyScope('docs/migration-rust-core.md', migration, true),
  ];
  const beforeRead = rust.split(/^##+ Read this before/m)[0];
  if (!beforeRead.includes(ONLY_BEGIN)) {
    problems.push(
      'rust/README.md: the statement is not before "Read this before turning it on"'
    );
  }
  return problems;
}
