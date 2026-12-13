#!/usr/bin/env bash
# rust-only: the committed device matrix.
# Sourced by rust-only.sh; do not run it.

write_matrix() {
  node - "$REPO" <<'JS'
const [repo] = process.argv.slice(2);
const fs = require('fs');
const OBSERVATIONS = [
  'HLS plays',
  'MP4 plays',
  'MP4 through the core',
  'policy picks victims',
  'protect keeps a video',
  'fallback event with JS busy',
  'log shown',
  'dump shown',
  'explainKey shown',
  'option removed banner',
  'background then foreground',
  'kill and reopen',
];
const load = (app, platform) => {
  try {
    return JSON.parse(fs.readFileSync(`${repo}/artifacts/release/rust-only-${app}-${platform}.json`, 'utf8'));
  } catch {
    return undefined;
  }
};
const cells = [];
const observations = [];
for (const app of ['example', 'example-expo']) {
  for (const platform of ['android', 'ios']) {
    const data = load(app, platform);
    const name = `core-only ${app} ${platform}`;
    const all = data?.observations ? Object.values(data.observations) : [];
    const accepted = all.length > 0 && all.every((value) => value.result === 'accepted');
    const reason = data?.notRun
      ? `not run: ${data.notRun} (${data.evidence})`
      : data
        ? `an observation did not hold, see below (${data.evidence})`
        : 'not run on this machine yet';
    cells.push(`| ${name} | ${app} | ${platform} | newest | ${accepted ? 'accepted' : 'not accepted'} | ${accepted ? data.evidence : reason} |`);
    cells.push(`| ${name} | ${app} | ${platform} | oldest | not accepted | no virtual device of the oldest system is installed |`);
    for (const what of OBSERVATIONS) {
      const found = data?.observations?.[what.toLowerCase()];
      const row = found
        ? found.result === 'accepted'
          ? `| ${what} | ${app} | ${platform} | accepted | ${data.evidence} |`
          : `| ${what} | ${app} | ${platform} | not accepted | ${found.reason} |`
        : `| ${what} | ${app} | ${platform} | not accepted | ${data?.notRun ? `the cell was not run: ${data.notRun}` : 'the cell was not run'} |`;
      observations.push(row);
    }
  }
}
const text = `# The Rust core as the default engine: device matrix

Release builds of \`example/\` and \`example-expo/\` on an iOS simulator and an Android emulator, one cell at a
time (\`bash scripts/acceptance/rust-only.sh <platform> <app>\`), both apps passing the same \`config\` from
\`CoreOnlyPanel.tsx\`: a limit of 2 videos and a policy function of the app. A Debug build is never evidence. A cell
that could not be run is \`not accepted\` with the reason, never a pass. The evidence folders are in
\`artifacts/acceptance/\` and are not committed.

## Cells

| cell | app | platform | system | result | evidence or reason |
|---|---|---|---|---|---|
${cells.join('\n')}

## Observations

| observation | app | platform | result | evidence or reason |
|---|---|---|---|---|
${observations.join('\n')}
| real iPhone and Android phone | | | not accepted | cut at betting: virtual devices only |

## Limits

- Virtual devices only; no real phone was used.
- The oldest supported systems are not run: no virtual device of them is installed.
- An MP4 plays through \`reverseProxyURL\`: the player gets an address on the core port and the app's log shows the
  core's request for it (\`MP4 through the core\`). Which ranges the player asked for is not read; the core's range
  handling and single flight are covered by \`cargo test --test mp4\`.
- The screen is observed by screenshots (\`screen-main.png\`) and by what the app reports from what it renders; the
  figures of \`docs/baseline/rust-only-perf.md\` are measured by \`scripts/acceptance/rust-compare.sh\`.
`;
fs.writeFileSync(`${repo}/docs/baseline/rust-only-matrix.md`, text);
JS
}
