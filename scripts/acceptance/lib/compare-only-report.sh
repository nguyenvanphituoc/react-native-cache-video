#!/usr/bin/env bash
# rust-compare only: the committed report and the phases of the second part.
# Sourced by rust-compare.sh; do not run it.

# write_only_report: both platforms' latest figures into the committed report
write_only_report() {
  node - "$REPO" <<'JS'
const [repo] = process.argv.slice(2);
const fs = require('fs');
const load = (platform) => {
  try {
    return JSON.parse(fs.readFileSync(`${repo}/artifacts/release/only-perf-${platform}.json`, 'utf8'));
  } catch {
    return undefined;
  }
};
const data = { android: load('android'), ios: load('ios') };
const measurements = [
  ['time to first byte', 'ttfb', 'ms', 'lower'],
  ['prefetch speed', 'speed', 'segments/s', 'higher'],
];
const reason = (platform) =>
  data[platform]?.notRun ? `not accepted: ${data[platform].notRun}` : `not accepted: not run on ${platform} yet`;
const rows = [];
const bar = [];
for (const [measurement, key, unit, better] of measurements) {
  for (const platform of ['android', 'ios']) {
    const found = {};
    for (const thread of ['idle', 'busy']) {
      for (const engine of ['js', 'core']) {
        const figure = data[platform]?.figures?.[`${engine}-${thread}`]?.[key];
        found[`${engine}-${thread}`] = figure?.figure;
        rows.push(
          figure?.figure !== undefined
            ? `| ${measurement} | ${platform} | ${engine} | ${thread} | ${figure.figure} | ${unit} | ${figure.all.length} | virtual-device |`
            : `| ${measurement} | ${platform} | ${engine} | ${thread} | ${data[platform]?.notRun ? reason(platform) : `not accepted: the launch gave no figure in every run (${figure ? figure.all.length : 0} of 3)`} | ${unit} | 0 | virtual-device |`
        );
      }
      const js = found[`js-${thread}`];
      const core = found[`core-${thread}`];
      let meets = 'n/a';
      let note = 'a figure is missing';
      if (js !== undefined && core !== undefined) {
        const holds = better === 'lower' ? core <= js : core >= js;
        meets = holds ? 'yes' : 'no';
        note = holds ? '' : 'the core is worse here: the report does not claim otherwise';
      }
      bar.push(`| ${measurement} | ${platform} | ${thread} | ${js ?? ''} | ${core ?? ''} | ${meets} | ${note} |`);
    }
  }
}
const middle = (list) => (list?.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : undefined);
const wrote = ['android', 'ios'].flatMap((platform) =>
  ['idle', 'busy'].flatMap((thread) =>
    ['js', 'core'].map((engine) => {
      const found = data[platform]?.figures?.[`${engine}-${thread}`]?.written;
      return found
        ? `| ${platform} | ${engine} | ${thread} | ${middle(found.all) ?? ''} | ${found.listed} | ${middle(found.calledMs) ?? ''} |`
        : `| ${platform} | ${engine} | ${thread} | not measured | | |`;
    })
  )
);
const trips = ['android', 'ios'].map((platform) => {
  const trip = data[platform]?.roundtrip;
  if (trip?.figure === undefined) {
    return `| ${platform} | ${reason(platform)} | ms | 0 | virtual-device | ${trip?.timeout ?? 2000} | n/a |`;
  }
  return `| ${platform} | ${trip.figure} | ms | ${trip.all.length} | virtual-device | ${trip.timeout} | ${trip.figure > trip.timeout / 2 ? 'yes' : 'no'} |`;
});
const when = (platform) => (data[platform]?.measured ? `measured ${data[platform].measured}` : 'not measured');
const text = `# The Rust core as the default engine: speed

The JavaScript proxy (\`js\`, the deprecated \`legacyJsProxy\`) and the Rust core (\`core\`) in the same Release build of
\`example/\`, with the JavaScript thread idle and then busy (blocked 80 ms of every 100 ms), on an Android emulator and
an iOS simulator of this Mac. Written by \`bash scripts/acceptance/rust-compare.sh <platform> only\`; the evidence of
each launch is in \`artifacts/acceptance/<run>-rust-compare-<platform>/\`. Every figure is of a virtual device and is
labelled so: it says nothing about a phone. A cell that could not be run is \`not accepted\` with the reason, never a
figure.

Android: ${when('android')}. iOS: ${when('ios')}.

## Figures

A figure is the median of 3 repetitions in one launch; each repetition empties the cache first.

| measurement | platform | engine | thread | figure | unit | runs | label |
|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## Bar

The bar is that, with the JavaScript thread idle, the core is no worse than the JavaScript proxy. The busy rows are
shown for comparison and are not a bar. Where the core is worse the answer is \`no\`; that is a result, not a failure
of the script.

| measurement | platform | thread | js proxy | core | meets the bar | note |
|---|---|---|---|---|---|---|
${bar.join('\n')}

## What each prefetch wrote

The prefetch speed is the segments written divided by the time until the last of them exists. The JavaScript proxy
caches the first segments of a video only (its \`segmentCount\`, 3 by default), the core caches every segment, so the
two rows of a pair do not write the same number of files. The last column is how long the call took to return.

| platform | engine | thread | segments written | segments listed | call returned after (ms) |
|---|---|---|---|---|---|
${wrote.join('\n')}

## Eviction round trip

From the core's \`eviction_request\` event to the \`eviction\` event it causes, read from the core's own clock, with
\`chooseVictims\` answering in the 500 ms poll of the library. Three rounds; the figure is the median of the slowest
request of each round. The core waits \`timeout\` ms for the policy; a round trip of more than half of it is named
here.

| platform | figure | unit | runs | label | timeout | more than half the timeout |
|---|---|---|---|---|---|---|
${trips.join('\n')}

## How each figure is taken

- **time to first byte**: from the app asking the proxy for a 1080p playlist that nobody has cached until the answer
  begins (\`fetch\` resolves), local test origin. A playlist, because \`reverseProxyURL\` proxies HLS playlists only. With the thread busy the answer is also seen late by JavaScript
  itself, for both engines.
- **prefetch speed**: the segments written of one video (\`ts/index.m3u8\`) divided by the seconds from asking for the
  prefetch until the last file exists: \`preCacheFor\` for the JavaScript proxy, \`prefetch\` for the core, with
  the defaults of each (the core: 1 video at a time, 4 files of it at once). The JavaScript proxy figure is taken after its
  preCacheFor call resolved and the files exist: the app counts the files that are cached (\`getCachedFileAsync\`)
  until no new one has appeared for 400 ms, and takes the time of the last one that appeared. The core figure is
  taken when its index lists the playlist and every segment.

## Limits

- Virtual devices only. A simulator shares this Mac's memory management; an emulator runs the app's code in
  translation. The figures differ from a phone's.
- The origin is local (loopback), so network time is almost nothing: the figures tell the cost of the proxies, not of
  a network.
- Three repetitions in one launch, not three launches. A difference smaller than the spread of the repetitions
  (\`only-figures.json\` of the evidence folder) is not a difference.
- Whether a launch was answered by the core is read from the core's own \`request\` and \`download\` log lines
  (none for the JavaScript proxy). On iOS the device log held no \`request\` line of the time-to-first-byte fetches
  (only \`download\` lines of the prefetch), so that those fetches were answered by the core is not confirmed there.
- The two engines do not write the same files (see "What each prefetch wrote"): a figure of segments per second
  carries the fixed cost of the playlist, which weighs more on the JavaScript proxy's few segments. It is the figure
  of what each engine does by default, not of the same work.
- Time to first byte of one engine moved between two launches of the same build by up to a factor of two (the
  JavaScript proxy on iOS, idle: 15 ms and 34 ms). Differences of a few milliseconds in that measurement are inside
  the noise of a virtual device; the busy rows are likewise a few milliseconds apart.
- Round 1 measured the core with a 20 ms poll and a download of one file at a time (158.7 segments/s on Android and
  149.3 on iOS, idle, where the JavaScript proxy then showed 294.1 and 263.2 for a call that returns early and wrote
  3 of 10 segments). Round 2 changed three things together, the poll of the core's figure (20 ms to 5 ms), the files
  of one video fetched at a time (1 to 4) and the way the JavaScript proxy's figure is taken; their effects were not
  measured apart.
- With the thread busy the figures of three repetitions can differ several times over, so a \`no\` in a busy row of
  the bar is a result of that run and not a settled finding. The idle rows are the bar.
- Not measured: a real phone, the oldest supported systems, memory, and playback start time. No gain is claimed.
`;
fs.writeFileSync(`${repo}/docs/baseline/rust-only-perf.md`, text);
JS
}

# run_only: the four perf launches and the round-trip launch
run_only() {
  local engine thread busy status=0
  for engine in js core; do
    for thread in idle busy; do
      busy=0
      [ "$thread" = busy ] && busy=1
      note "perf: $engine, thread $thread"
      "run_only_$PLATFORM" "$engine-$thread" "step=perf&engine=$engine&busy=$busy" || {
        fail run RUN_FAILED "perf $engine $thread: the app did not finish (see origin-only-$engine-$thread.log)"
        status=1
      }
    done
  done
  note "eviction round trip"
  "run_only_$PLATFORM" roundtrip "step=roundtrip" || {
    fail run RUN_FAILED "round trip: the app did not finish (see origin-only-roundtrip.log)"
    status=1
  }
  only_figures "$PLATFORM" "$EVIDENCE" | tee -a "$EVIDENCE/result.txt"
  [ "${PIPESTATUS[0]}" = 0 ] || status=1
  if [ -s "$EVIDENCE/only-figures.json" ]; then
    node -e '
      const fs = require("fs");
      const [file, out] = process.argv.slice(1);
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      data.measured = new Date().toISOString().slice(0, 10);
      fs.writeFileSync(out, JSON.stringify(data, null, 2));
    ' "$EVIDENCE/only-figures.json" "$REPO/artifacts/release/only-perf-$PLATFORM.json"
    write_only_report
    note "docs/baseline/rust-only-perf.md written"
  fi
  return "$status"
}
