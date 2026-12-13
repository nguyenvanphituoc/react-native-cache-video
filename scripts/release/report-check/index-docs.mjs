export const SCOPE = [
  ['the four modes', /four\s+modes/i],
  ['the index', /\bindex\b/i],
  ['the default proxy', /default\s+proxy/i],
  ['a custom policy or delegate', /custom[^.]*(policy|delegate)/i],
  ['a urlKeyExtractor', /urlKeyExtractor/],
  ['the JavaScript registry', /JavaScript\s+registry/i],
  [
    'the old file left untouched',
    /(untouched|not changed|never changed|never writes|left as it is)/i,
  ],
];
// a sentence that says a limit holds (or is within)
export const LIMIT_CLAIM =
  /\b(limits?|capacity)\b[^.\n]*\b(holds?|held|stays? within|kept within)\b|\bwhile JavaScript (is )?(busy|paused|blocked)\b/i;
export const EVERY_MODE =
  /\b(limits?|capacity)\b[^.\n]*\b(holds?|stays?)\b[^.\n]*\b(every|all) modes?\b|\b(every|all) modes?\b[^.\n]*\b(limits?|capacity)\b[^.\n]*\b(holds?|stays?)\b/i;

export function checkScope(name, text) {
  const problems = [];
  let offset = 0;
  let scopeAt = -1;
  for (const block of text.split(/\n{2,}/)) {
    if (SCOPE.every(([, pattern]) => pattern.test(block))) {
      scopeAt = offset;
      break;
    }
    offset += block.length + 2;
  }
  if (scopeAt < 0) {
    const best = text
      .split(/\n{2,}/)
      .map((block) =>
        SCOPE.filter(([, pattern]) => !pattern.test(block)).map(
          ([what]) => what
        )
      );
    const least = best.reduce(
      (a, b) => (b.length < a.length ? b : a),
      SCOPE.map(([what]) => what)
    );
    problems.push(
      `${name}: no paragraph states the scope (it lacks: ${least.join(', ')})`
    );
  }
  const claim = text.search(LIMIT_CLAIM);
  if (claim >= 0 && scopeAt >= 0 && claim < scopeAt) {
    problems.push(
      `${name}: a claim that a limit holds comes before the statement of scope`
    );
  }
  if (EVERY_MODE.test(text)) {
    problems.push(`${name}: it claims that a limit holds in every mode`);
  }
  return problems;
}

export function checkIndexDocs({ readme, changelog, rust }) {
  const newest = changelog.split(/^##\s/m).find((part, i) => i > 0) ?? '';
  const beforeRead = rust.split(/^##+ Read this before/m)[0];
  const problems = [
    ...checkScope('README.md', readme),
    ...checkScope('CHANGELOG.md', newest),
    ...checkScope('rust/README.md', rust),
  ];
  // the scope comes before the rest of the Rust README's text, not after it
  if (
    !SCOPE.every(([, pattern]) =>
      beforeRead
        .split(/\n{2,}/)
        .some((block) => SCOPE.every(([, p]) => p.test(block)))
    )
  ) {
    problems.push(
      'rust/README.md: the statement of scope is not before "Read this before turning it on"'
    );
  }
  const all = `${readme}\n${changelog}\n${rust}`;
  for (const [what, pattern] of [
    [
      'getCachedFile returns undefined in the index mode',
      /getCachedFile\(?\)?[^.\n]*undefined/,
    ],
    [
      'a locally played MP4 is not counted as an access',
      /not counted as an access/i,
    ],
    [
      'no HIT is emitted today',
      /\b(No|no|not|never) [^.\n]*\bHIT\b|\bHIT\b[^.\n]*\b(not|never|no)\b/,
    ],
    [
      'REQ-021, REQ-043 and REQ-050 were never compared',
      /REQ-021[\s\S]{0,80}REQ-043[\s\S]{0,80}REQ-050/,
    ],
    [
      'the open items of the Rust release stay open',
      /still open|stay open|remain open/i,
    ],
  ]) {
    if (!pattern.test(all)) {
      problems.push(`the documents do not say: ${what}`);
    }
  }
  return problems;
}
