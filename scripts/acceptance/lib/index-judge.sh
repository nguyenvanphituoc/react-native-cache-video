#!/usr/bin/env bash
# rust-index: the verdict over the evidence of a cell.
# Sourced by rust-index.sh; do not run it.

# judge <folder holding origin.log and the snap-* files> — exit 1 on any FAIL line
judge() {
  node - "$1" "$CELL" "$LIMIT" <<'JS'
const [folder, cell, limitText] = process.argv.slice(2);
const limit = Number(limitText);
const fs = require('fs');
const text = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8');
  } catch {
    return undefined;
  }
};
const parse = (value) => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};
const origin = (text('origin.log') ?? '').split('\n').filter(Boolean).map(parse).filter(Boolean);
const events = origin
  .map((line, at) => (line.report ? { ...line.report, pos: at } : undefined))
  .filter(Boolean);
const rep = (step, run) => events.find((e) => e.step === step && (run === undefined || e.run === run));
const reps = (step, run) => events.filter((e) => e.step === step && (run === undefined || e.run === run));
const mark = (label) => events.find((e) => e.step === 'mark' && e.label === label);
// what the origin was asked after one event and before another
const requestsBetween = (from, to) =>
  from && to
    ? origin.slice(from.pos + 1, to.pos).filter((l) => l.method && !l.report && l.path !== '/__mode')
    : [];

const PREFIX = 'react-native-cache-video-';
const snap = (label) => {
  const files = text(`snap-${label}.files`);
  if (files === undefined) {
    return undefined;
  }
  const list = files
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const at = line.indexOf(' ');
      const path = line.slice(at + 1);
      return { size: Number(line.slice(0, at)), path, name: path.slice(path.lastIndexOf('/') + 1) };
    });
  const index = text(`snap-${label}.index`);
  return {
    list,
    registry: (text(`snap-${label}.registry`) ?? 'absent').trim(),
    index: index === undefined ? undefined : (parse(index) ?? null),
    disk: list.filter((f) => f.name.startsWith(PREFIX) && !f.name.endsWith('.core.part')).map((f) => f.name),
    parts: list.filter((f) => f.name.endsWith('.core.part')).map((f) => f.name),
  };
};
const listed = (s) => (s?.index?.entries ?? []).flatMap((entry) => entry.files.map((file) => file.name));

let failures = 0;
const say = (verdict, line) => console.log(`${verdict} ${cell} ${line}`);
const check = (name, problems) => {
  if (problems.length) {
    failures += 1;
    say('FAIL', `${name}: ${problems.join('; ')}`);
  } else {
    say('PASS', name);
  }
};

// every step started, in the mode it was asked for, in the index mode when it
// has to be
const started = (run, { index }) => {
  const start = rep('ix-start', run);
  if (!start) {
    return [`the ${run} run reported no start`];
  }
  const problems = [];
  if (start.state !== 'ready') problems.push(`server state ${start.state}`);
  if (index) {
    if (start.core !== '1') problems.push('the option (rustPlayback) was off');
    if (start.extractor !== '0') problems.push('a urlKeyExtractor was set');
    if (start.mode !== 'core-index') {
      problems.push(`the cache owner was '${start.mode}' ${start.reason ?? ''}, not core-index`.trim());
    }
    if (!['lfu', 'lfusize', 'free'].includes(start.policy)) {
      problems.push(`the policy was ${start.policy}, not a built-in one (lfu, lfusize, free)`);
    }
  } else {
    if (start.core !== '0') problems.push('the default proxy run had the option on');
    if (start.mode === 'core-index') problems.push('the default proxy run was in the index mode');
  }
  return problems;
};
const played = (run, sources) =>
  sources.flatMap((source) => {
    const found = reps('ix-played', run).find((e) => e.source === source);
    return !found ? [`${source} was not played`] : found.ok !== '1' ? [`${source} stopped at ${found.at}s ${found.error}`] : [];
  });
const failed = events.filter((e) => e.step === 'ix-failed');
check('no step of the app failed', failed.map((e) => e.error));

// (b) the upgrade ---------------------------------------------------------------
const seeded = snap('seeded');
check('the default proxy cached the videos with the JavaScript registry', [
  ...started('seed', { index: false }),
  ...played('seed', ['mpegts', 'byterange', 'mp4']),
  ...(rep('ix-done', 'seed') ? [] : ['the seed run did not finish']),
  ...(!seeded ? ['no snapshot of the seeded cache'] : []),
  ...(seeded && seeded.registry === 'absent' ? ['the registry file was not written'] : []),
  ...(seeded && seeded.disk.length === 0 ? ['no cached file'] : []),
  ...(seeded && seeded.index !== undefined ? ['an index file exists before the option was turned on'] : []),
]);

const upgraded = snap('upgraded');
const mediaAsked = requestsBetween(mark('upgrade-begin'), mark('upgrade-end')).filter((l) =>
  /\.(ts|m4s|mp4)$/.test(l.path)
);
check('the option on: the videos play with the origin cut and nothing is downloaded again', [
  ...started('upgrade', { index: true }),
  ...played('upgrade', ['mpegts', 'byterange', 'mp4']),
  ...(rep('ix-done', 'upgrade') ? [] : ['the upgrade run did not finish']),
  ...(mark('upgrade-begin') && mark('upgrade-end') ? [] : ['no marks round the upgrade run']),
  ...mediaAsked.slice(0, 3).map((l) => `the origin was asked for ${l.path}`),
]);
check('the index holds every file the registry run cached, and the old file is as it was', [
  ...(!upgraded ? ['no snapshot after the upgrade'] : []),
  ...(upgraded && !upgraded.index ? ['no index file after the upgrade'] : []),
  ...(upgraded && seeded
    ? seeded.disk
        .filter((name) => !listed(upgraded).includes(name))
        .slice(0, 3)
        .map((name) => `${name} is not in the index`)
    : []),
  ...(upgraded && seeded && upgraded.registry !== seeded.registry
    ? [`the registry file changed (${seeded.registry.slice(0, 8)} -> ${upgraded.registry.slice(0, 8)})`]
    : []),
]);

// (c) the limit with JavaScript blocked ----------------------------------------
const during = snap('limit-during');
const blocking = rep('ix-blocking', 'limit');
const unblocked = rep('ix-unblocked', 'limit');
const duringMark = mark('limit-during');
const silent = events.filter(
  (e) => blocking && unblocked && e.pos > blocking.pos && e.pos < unblocked.pos && e.step !== 'mark'
);
const before = snap('limit-before');
const limitBytes = limit * 1024 * 1024;
const bytesOf = (s) => s.list.filter((f) => s.disk.includes(f.name)).reduce((sum, f) => sum + f.size, 0);
// what the origin sent for the new video after the snapshot before
const sent = (() => {
  const from = mark('limit-before');
  return from && blocking
    ? origin
        .slice(from.pos + 1)
        .filter((l) => l.path?.startsWith('/fmp4/') && l.status === 200)
        .reduce((sum, l) => sum + (l.bytes ?? 0), 0)
    : 0;
})();
check('with JavaScript blocked a video grows the cache and the folder stays within the limit', [
  ...started('limit', { index: true }),
  ...(rep('ix-start', 'limit')?.policy === 'lfusize' ? [] : ['the limit run did not use the size limit (lfusize)']),
  ...(blocking && duringMark && unblocked && blocking.pos < duringMark.pos && duringMark.pos < unblocked.pos
    ? []
    : ['the snapshot was not taken between the app saying it blocks and it saying it is back']),
  ...silent.map((e) => `the app reported '${e.step}' while it was blocked`),
  ...(requestsBetween(blocking, duringMark).some((l) => l.path.startsWith('/fmp4/'))
    ? []
    : ['the core did not fetch the new video while JavaScript was blocked']),
  ...(!during || !during.index ? ['no index in the snapshot taken while blocked'] : []),
  ...(during && bytesOf(during) > limitBytes
    ? [`${bytesOf(during)} bytes of cached files while blocked, the limit is ${limit} MB (${limitBytes} bytes)`]
    : []),
  ...(during?.index && during.index.entries.length === 0 ? ['the index is empty'] : []),
  ...(before && bytesOf(before) > limitBytes ? [`the cache was over the limit before (${bytesOf(before)} bytes)`] : []),
  ...(before && sent > 0 && bytesOf(before) + sent <= limitBytes
    ? [`${bytesOf(before)} bytes cached and ${sent} bytes of the new video fit in the limit, so nothing had to be evicted`]
    : []),
  ...(sent === 0 ? ['the origin sent no byte of the new video'] : []),
  ...(during?.index
    ? during.disk.filter((name) => !listed(during).includes(name)).slice(0, 3).map((name) => `${name} is on disk and not in the index`)
    : []),
  ...(during?.index
    ? listed(during).filter((name) => !during.disk.includes(name)).slice(0, 3).map((name) => `${name} is in the index and not on disk`)
    : []),
  ...(before && during && before.disk.some((name) => !during.disk.includes(name))
    ? []
    : ['no file of an earlier video was removed']),
]);

// (a) the kill --------------------------------------------------------------
const killed = snap('killed');
const restarted = snap('restarted');
const killNote = text('kill.txt') ?? '';
check('the process was killed while a download was in flight', [
  ...started('kill', { index: true }),
  ...(rep('ix-downloading', 'kill') ? [] : ['the app did not report a download']),
  ...(rep('ix-done', 'kill') ? ['the app finished by itself, it was not killed'] : []),
  ...(/^killed \d+ gone$/m.test(killNote) ? [] : [`kill.txt does not say the process was killed and gone: '${killNote.trim()}'`]),
  ...(killed && killed.parts.length > 0 ? [] : ['no .core.part file at the kill: nothing was in flight']),
  ...(origin.some((l) => l.path?.startsWith('/hd/seg')) ? [] : ['the origin saw no segment request']),
]);
check('after the kill the next start: the index matches the files on disk', [
  ...started('verify', { index: true }),
  ...(!restarted ? ['no snapshot after the restart'] : []),
  ...(restarted && !restarted.index ? ['no readable index file after the restart'] : []),
  ...(restarted?.parts.length ? [`part files left: ${restarted.parts.join(' ')}`] : []),
  ...(restarted?.index
    ? restarted.disk.filter((name) => !listed(restarted).includes(name)).slice(0, 3).map((name) => `${name} is on disk and not in the index`)
    : []),
  ...(restarted?.index
    ? listed(restarted).filter((name) => !restarted.disk.includes(name)).slice(0, 3).map((name) => `${name} is in the index and not on disk`)
    : []),
  ...(restarted?.index && restarted.index.entries.some((e) => e.files.length === 0) ? ['an entry lists no file'] : []),
]);

process.exit(failures ? 1 : 0);
JS
}
