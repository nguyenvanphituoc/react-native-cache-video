export function checkNotes({ pkg, changelog, readme }) {
  const problems = [];
  const version = JSON.parse(pkg).version;
  if (version !== '0.7.0') {
    problems.push(`package.json is version ${version}, not 0.7.0`);
  }
  const entry = changelog.match(/^#{1,3}\s*\[?v?(\d+\.\d+\.\d+)\]?/m)?.[1];
  if (entry !== version) {
    problems.push(
      `the newest changelog entry is ${
        entry ?? 'missing'
      }, package.json is ${version}`
    );
  }
  const section = changelog.split(/^#{1,3}\s*\[?v?\d+\.\d+\.\d+/m)[1] ?? '';
  for (const [name, pattern] of [
    ['the secret', /secret/i],
    ['private origins', /private/i],
    ['the limits', /limit/i],
    [
      'the JavaScript proxy is unchanged',
      /javascript proxy[^\n]*(unchanged|no secret|not changed)/i,
    ],
  ]) {
    if (!pattern.test(section)) {
      problems.push(
        `the changelog entry of ${version} does not mention ${name}`
      );
    }
  }
  const security =
    readme.match(
      /^#{1,4}\s*Security[^\n]*\n([\s\S]*?)(?=^#{1,4}\s|$(?![\s\S]))/m
    )?.[1] ?? '';
  if (!security) {
    problems.push('README has no Security section');
  }
  const both = `${security}\n${section}`;
  const first =
    security.split('\n').find((line) => line.trim() && !line.startsWith('#')) ??
    '';
  if (!/no authentication/i.test(first)) {
    problems.push(
      'the Security section does not say first that by default there is no authentication'
    );
  }
  for (const [name, pattern] of [
    [
      'the secret applies only when the core serves (option on, no urlKeyExtractor)',
      /urlKeyExtractor/,
    ],
    ['the secret', /secret/i],
    [
      'private and loopback origins are refused',
      /private[^\n]*loopback|loopback[^\n]*private/i,
    ],
    [
      'the limit values (8 MiB, 2 GiB, 64, 30 s)',
      /8 MiB[\s\S]*2 GiB[\s\S]*64[\s\S]*30 s/i,
    ],
    ["total cache size is cachePolicy's job", /cachePolicy/],
    [
      'the publish workflow has never run',
      /publish workflow[^\n]*never (been )?run|never run[^\n]*publish workflow/i,
    ],
  ]) {
    if (!pattern.test(both)) {
      problems.push(`the Security section or the notes do not say: ${name}`);
    }
  }
  if (
    !/(resolve|ask for)[^\n]*(address|URL)[^\n]*again|stored (proxy )?address/i.test(
      both + readme
    )
  ) {
    problems.push(
      'the notes do not say that an app with a stored proxy address resolves it again'
    );
  }
  if (
    !/rustPlayback|option off|JavaScript proxy/i.test(readme) ||
    !/no secret|without a secret/i.test(both + readme)
  ) {
    problems.push(
      'the notes do not say that with the option off the JavaScript proxy is unchanged and has no secret'
    );
  }
  return problems;
}

// The cache index: its matrix report, and the order of its documents.
