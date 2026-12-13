#!/usr/bin/env bash
# rust-only: the verdict over the evidence of a cell.
# Sourced by rust-only.sh; do not run it.

# judge: reads origin-*.log, writes observations into RESULT_JSON, prints PASS/FAIL
judge() {
  node - "$EVIDENCE" "$CELL" "$RESULT_JSON" "$PLATFORM" "$APP" "${MAIN_ALIVE:-0}" "${EVIDENCE#"$REPO"/}" <<'JS'
const [folder, cell, out, platform, app, mainAlive, evidence] = process.argv.slice(2);
const fs = require('fs');
const lines = (name) => {
  try {
    return fs.readFileSync(`${folder}/${name}`, 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};
const json = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
// the core's own log lines of one launch, as the device log holds them
const coreLines = (run) =>
  lines(`core-${run}.log`)
    .map((line) => json(line.slice(line.indexOf('APPLOG ') + 7)))
    .filter(Boolean);
const reports = (run) =>
  lines(`origin-${run}.log`)
    .map(json)
    .filter((line) => line?.report)
    .map((line) => ({ ...line.report, ts: line.ts }));
const removed = reports('removed');
const main = reports('main');
const verify = reports('verify');
const find = (list, step, test = () => true) => list.find((report) => report.step === step && test(report));
const played = (list, source) => find(list, 'played', (report) => report.source === source && report.ok === '1');
const screen = (name) => fs.existsSync(`${folder}/${name}`) && fs.statSync(`${folder}/${name}`).size > 0;

const policy = find(main, 'policy');
const fallback = find(main, 'fallback');
const log = find(main, 'log');
const dump = find(main, 'dump');
const explain = find(main, 'explain');
const bgfg = find(main, 'bgfg');
const banner = find(removed, 'banner');
const verifyDump = find(verify, 'verify-dump');
const verifyDone = find(verify, 'verify-done');
const mp4Core = find(main, 'mp4-core');
const protect = find(main, 'protect');
const appstate = find(main, 'appstate');
const roundtrip = main.filter((report) => report.step === 'roundtrip');

const failed = (list) => find(list, 'failed')?.error;
const why = (list, problem) => problem || (failed(list) ? `the app reported: ${failed(list)}` : 'no report');
const observations = {
  'hls plays': played(main, 'hls') ? '' : why(main, 'HLS did not play through the core'),
  'mp4 plays': played(main, 'mp4') ? '' : why(main, 'MP4 did not play through the core'),
  // REQ-24.6: the player's address is the core's, and the core logged the request for it
  'mp4 through the core': !mp4Core
    ? why(main, '')
    : Number(mp4Core.onCore) !== 1
      ? 'the address the player got for the MP4 is not on the core port'
      : Number(mp4Core.requests) < 1
        ? 'the log of the core holds no request for video.mp4'
        : '',
  'policy picks victims': !policy
    ? why(main, '')
    : Number(policy.calls) < 1
      ? 'the policy of the app was never asked'
      : Number(policy.gone) !== 1
        ? `the victims ${policy.victims} are still in the index`
        : Number(policy.held) !== 1
          ? `the index kept more than 2 videos: ${policy.kept}`
          : '',
  // REQ-27: the video used longest ago, which the fallback would take first, is protected
  'protect keeps a video': !protect
    ? why(main, '')
    : !protect.guarded
      ? 'no video was cached to protect'
      : Number(protect.held) !== 1
        ? `the protected video ${protect.guarded} is gone from the index`
        : Number(protect.entries) > Number(protect.limit)
          ? `no eviction made room: ${protect.entries} videos for a limit of ${protect.limit}`
          : '',
  'fallback event with js busy': !fallback
    ? why(main, '')
    : Number(fallback.seen) !== 1
      ? 'no policy_fallback event reached onLog after the JavaScript thread was busy'
      : '',
  'log shown': !log ? why(main, '') : Number(log.events) > 0 && Number(log.requests) > 0 ? '' : 'the log of the screen held no request event',
  'dump shown': !dump ? why(main, '') : Number(dump.entries) > 0 ? '' : 'the index list of the screen was empty',
  'explainkey shown': !explain
    ? why(main, '')
    : explain.rule === 'none' || Number(explain.same) !== 1
      ? `explainKey named no rule or a different key (rule ${explain.rule})`
      : '',
  'option removed banner': !banner ? why(removed, '') : banner.code === 'OPTION_REMOVED' ? '' : `the banner shows ${banner.code}`,
  'background then foreground': !bgfg
    ? why(main, '')
    : !/background/.test(bgfg.states) || bgfg.states.lastIndexOf('active') < bgfg.states.indexOf('background')
      ? `the app saw the states ${bgfg.states}`
      : bgfg.server !== 'ready' || Number(bgfg.entries) < 1
        ? `after foreground the server is ${bgfg.server} and the index lists ${bgfg.entries}`
        : !played(main, 'after-foreground')
          ? 'the cached video did not play after the foreground'
          : !appstate
            ? 'the app state was not reported to the core'
            : Number(appstate.failed) !== 0
              ? 'reportAppState was refused (app_state_failed in the log)'
              : '',
  'kill and reopen': !verifyDump
    ? why(verify, '')
    : Number(verifyDump.entries) < 1
      ? 'the index listed nothing after the kill'
      : Number(verifyDone?.played) === 1
        ? ''
        : 'the cached video did not play again with the origin stopped',
};

let failures = 0;
const result = { measured: new Date().toISOString().slice(0, 10), evidence, observations: {}, roundtrip: [] };
const check = (name, problem) => {
  failures += problem ? 1 : 0;
  result.observations[name] = problem ? { result: 'not accepted', reason: problem } : { result: 'accepted' };
  console.log(`${problem ? 'FAIL' : 'PASS'} ${cell} ${name}${problem ? `: ${problem}` : ''}`);
};
for (const [name, problem] of Object.entries(observations)) {
  check(name, problem);
}
// the screen of the app is looked at by a person; the files must exist
const screens = ['screen-main.png', 'screen-removed.png'].filter((name) => !screen(name));
check('screens saved', screens.length ? `missing ${screens.join(', ')}` : '');
check('app alive after the main run', mainAlive === '1' ? '' : 'the process was gone at the end of the main run');
// not a condition: the device log of an iOS simulator does not always hold the core's request lines
result.mp4DeviceLogRequests = coreLines('main').filter((line) => line.event === 'request' && String(line.resource).endsWith('/video.mp4')).length;
result.roundtrip = roundtrip.map((report) => ({ ms: Number(report.ms), requests: Number(report.requests), answered: Number(report.answered), timeout: Number(report.timeout) }));
fs.writeFileSync(out, JSON.stringify(result, null, 2));
process.exit(failures ? 1 : 0);
JS
}
