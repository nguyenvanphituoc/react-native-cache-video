import * as React from 'react';
import { getServerState, type CoreConfig } from 'react-native-cache-video';
import {
  appStates,
  policyCalls,
  VIDEOS,
  MP4,
  type Banner,
  type Shown,
} from './config';
import {
  BUSY_MS,
  EVICTION_TIMEOUT_MS,
  MAX_VIDEOS,
  ORIGIN,
  blockJavaScript,
  isKey,
  report,
  sleep,
  waitFor,
  type CoreOnlyRun,
} from './shared';
import type { usePanelActions } from './usePanelActions';

type Actions = ReturnType<typeof usePanelActions>;

// What the run does by itself: the main run, the verify run after a kill and
// the round trip run, reporting to the test origin.
export function useCoreOnlyScenario({
  run,
  shown,
  banner,
  config,
  actions: { cacheManager, setLine, dump, explain, play, prefetchAll },
}: {
  run: CoreOnlyRun;
  shown: React.MutableRefObject<Shown>;
  banner?: Banner;
  config: CoreConfig;
  actions: Pick<
    Actions,
    'cacheManager' | 'setLine' | 'dump' | 'explain' | 'play' | 'prefetchAll'
  >;
}) {
  const started = React.useRef(false);
  React.useEffect(() => {
    if (started.current || banner || run.removed) {
      return;
    }
    started.current = true;

    // an eviction request measured by the core's own clock: from its request
    // to the eviction that answers it
    const roundTrip = async () => {
      const events = shown.current.log;
      const requests = events.filter((e) => e.event === 'eviction_request');
      const times: number[] = [];
      for (const request of requests) {
        const answer = events.find(
          (e) => e.event === 'eviction' && e.requestId === request.requestId
        );
        if (answer) {
          times.push(Number(answer.ts) - Number(request.ts));
        }
      }
      await report({
        step: 'roundtrip',
        ms: times.length ? Math.max(...times) : -1,
        requests: requests.length,
        answered: times.length,
        timeout: EVICTION_TIMEOUT_MS,
      });
    };

    const main = async () => {
      await report({
        step: 'start',
        state: getServerState().status,
        port: getServerState().port ?? 0,
        engine: 'core',
      });
      await cacheManager.clear();
      await report({ step: 'cleared' });
      shown.current = { ...shown.current, log: [] };

      // 1. HLS and MP4 play through the default core: both addresses are
      // the core's, and the core logs the request for each
      await play('hls', cacheManager.reverseProxyURL(VIDEOS[0]!), 3);
      const mp4Address = cacheManager.reverseProxyURL(MP4);
      const corePort = getServerState().port;
      const asked = (file: string) =>
        shown.current.log.filter(
          (e) => e.event === 'request' && String(e.resource).endsWith(file)
        );
      await play('mp4', mp4Address, 3);
      await waitFor(() => asked('/video.mp4').length > 0, 6000);
      const mp4Requests = asked('/video.mp4');
      await report({
        step: 'mp4-core',
        // the player's address is on the core's port
        onCore:
          corePort !== null &&
          mp4Address.startsWith(`http://127.0.0.1:${corePort}/`) &&
          !mp4Address.startsWith(ORIGIN)
            ? 1
            : 0,
        requests: mp4Requests.length,
        status: String(mp4Requests[0]?.status ?? ''),
      });
      const afterPlay = await dump();
      await report({
        step: 'dump',
        entries: afterPlay.length,
        files: afterPlay.map((entry) => entry.files).join(','),
        when: 'play',
      });

      // 2. explainKey and the log on the screen
      const explained = await explain();
      await report({
        step: 'explain',
        key: explained.key.key,
        rule: explained.key.rule ?? 'none',
        same: explained.key.key === explained.same.key ? 1 : 0,
      });
      await report({
        step: 'log',
        events: shown.current.log.length,
        requests: shown.current.log.filter((e) => e.event === 'request').length,
      });

      // 3. a limit of 2 videos and the policy: three videos go in
      await cacheManager.clear();
      await sleep(500);
      await report({ step: 'limit', capacity: MAX_VIDEOS });
      const added = await prefetchAll(VIDEOS);
      await waitFor(() => policyCalls.current.length > 0, 8000);
      await sleep(1500);
      const kept = await dump();
      const call = policyCalls.current[0];
      const victims = call?.victims ?? [];
      await report({
        step: 'policy',
        taken: added.taken,
        finished: added.finished ? 1 : 0,
        calls: policyCalls.current.length,
        victims: victims.join(','),
        kept: kept.map((entry) => entry.key).join(','),
        held: kept.length <= MAX_VIDEOS ? 1 : 0,
        gone:
          victims.length > 0 &&
          victims.every((key) => !kept.some((entry) => entry.key === key))
            ? 1
            : 0,
      });
      await roundTrip();

      // 3b. a protected video is not a victim: the one used longest ago, which
      // the built-in policy would take first, is protected
      const guarded = kept[0]?.key ?? '';
      await cacheManager.configure({
        ...config,
        cache: { ...config.cache, protect: guarded ? [guarded] : [] },
      });
      await waitFor(() => getServerState().status === 'ready', 15000);

      // 4. the fallback event, with JavaScript busy longer than the timeout
      const calls = policyCalls.current.length;
      shown.current = { ...shown.current, log: [] };
      await cacheManager.prefetch([`${ORIGIN}/hd/index.m3u8`]);
      await report({ step: 'busy-start' });
      blockJavaScript(BUSY_MS);
      await waitFor(
        () => shown.current.log.some((e) => e.event === 'policy_fallback'),
        20000
      );
      const fallback = shown.current.log.find(
        (e) => e.event === 'policy_fallback'
      );
      await report({
        step: 'fallback',
        seen: fallback ? 1 : 0,
        level: String(fallback?.level ?? ''),
        policyCalls: policyCalls.current.length - calls,
      });
      await sleep(1500);
      const afterBusy = await dump();
      await report({
        step: 'protect',
        guarded,
        held: afterBusy.some((entry) => entry.key === guarded) ? 1 : 0,
        entries: afterBusy.length,
        limit: MAX_VIDEOS,
      });

      // 5. background, then foreground: the script moves the app
      setLine('background');
      await report({ step: 'bgfg-ready' });
      await waitFor(() => appStates.current.includes('background'), 60000);
      await waitFor(
        () =>
          appStates.current.lastIndexOf('active') >
          appStates.current.indexOf('background'),
        60000
      );
      await sleep(2000);
      const back = await dump();
      await report({
        step: 'bgfg',
        states: appStates.current.join(','),
        server: getServerState().status,
        entries: back.length,
      });
      await play('after-foreground', cacheManager.reverseProxyURL(VIDEOS[0]!));
      // the app's state to the core by hand, as the provider does at each change
      cacheManager.reportAppState('background');
      cacheManager.reportAppState('active');
      await sleep(1000);
      await report({
        step: 'appstate',
        failed: shown.current.log.some((e) => e.event === 'app_state_failed')
          ? 1
          : 0,
      });
      await report({ step: 'main-done' });
      setLine('done');
    };

    // after a kill: the cache survived and plays with the origin stopped
    const verify = async () => {
      await report({
        step: 'start',
        state: getServerState().status,
        port: getServerState().port ?? 0,
        engine: 'core',
      });
      const entries = await dump();
      await report({ step: 'verify-dump', entries: entries.length });
      await fetch(`${ORIGIN}/__mode?set=stopped`);
      let played = false;
      for (const address of VIDEOS) {
        const { key } = await cacheManager.explainKey(address);
        if (entries.some((entry) => isKey(entry.key, key))) {
          played = await play(
            'after-kill',
            cacheManager.reverseProxyURL(address)
          );
          break;
        }
      }
      await fetch(`${ORIGIN}/__mode?set=normal`);
      await report({ step: 'verify-done', played: played ? 1 : 0 });
      setLine('done');
    };

    const measureOnly = async () => {
      await report({ step: 'start', state: getServerState().status });
      await cacheManager.clear();
      await sleep(500);
      for (let round = 0; round < 3; round += 1) {
        shown.current = { ...shown.current, log: [] };
        await cacheManager.clear();
        await sleep(500);
        await prefetchAll(VIDEOS);
        await waitFor(() => policyCalls.current.length > round, 8000);
        await sleep(1500);
        await roundTrip();
      }
      await report({ step: 'roundtrip-done' });
      setLine('done');
    };

    const go = async () => {
      await waitFor(() => getServerState().status === 'ready');
      if (run.step === 'verify') {
        await verify();
      } else if (run.step === 'roundtrip') {
        await measureOnly();
      } else {
        await main();
      }
      await report({ step: 'done' });
    };
    go().catch((error) => report({ step: 'failed', error: String(error) }));
  }, [
    cacheManager,
    run,
    banner,
    config,
    dump,
    explain,
    play,
    prefetchAll,
    shown,
    setLine,
  ]);
}
