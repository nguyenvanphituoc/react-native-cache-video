import * as React from 'react';
import { SafeAreaView, Text } from 'react-native';
import {
  CacheManagerProvider,
  getServerState,
  useProxyCacheManager,
} from 'react-native-cache-video';
import {
  ORIGIN,
  blockJavaScript,
  isKey,
  report,
  sleep,
  waitFor,
  type CoreOnlyRun,
} from './shared';
import { styles } from './styles';

// How often a figure of `perf` is taken in one launch.
const PERF_RUNS = 3;
// The JavaScript thread of a `perf` run is blocked this long of every 100 ms.
const PERF_BUSY_MS = 80;
// room for every video, on a test origin that is on this device
const CONFIG = {
  cache: { maxVideos: 20 },
  // the whole video, so the time is that of every segment
  prefetch: { segmentCount: 100 },
  origin: { allowPrivateHosts: ['127.0.0.1'] },
  logging: { level: 'info' as const },
};

function PerfScenario({ run }: { run: CoreOnlyRun }) {
  const { cacheManager } = useProxyCacheManager();
  const [line, setLine] = React.useState('starting');
  const started = React.useRef(false);

  React.useEffect(() => {
    if (!run.busy) {
      return;
    }
    let live = true;
    const tick = () => {
      if (live) {
        blockJavaScript(PERF_BUSY_MS);
        setTimeout(tick, 20);
      }
    };
    const timer = setTimeout(tick, 20);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [run.busy]);

  React.useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const empty = () => cacheManager.clear();
    const go = async () => {
      await waitFor(() => getServerState().status === 'ready');
      await report({
        step: 'perf-start',
        engine: 'core',
        busy: run.busy ? 1 : 0,
        state: getServerState().status,
      });
      // the segments of the video that is prefetched
      const playlist = await fetch(`${ORIGIN}/ts/index.m3u8`).then((r) =>
        r.text()
      );
      const segmentNames = playlist
        .split('\n')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== '' && !entry.startsWith('#'));
      const segments = segmentNames.length;
      for (let round = 0; round < PERF_RUNS; round += 1) {
        setLine(`ttfb ${round}`);
        await empty();
        await sleep(300);
        const begun = Date.now();
        const response = await fetch(
          cacheManager.reverseProxyURL(`${ORIGIN}/hd/index.m3u8?round=${round}`)
        );
        const ttfb = Date.now() - begun;
        await response.arrayBuffer();
        await report({ step: 'perf-ttfb', ms: ttfb, status: response.status });

        setLine(`prefetch ${round}`);
        await empty();
        await sleep(300);
        const since = Date.now();
        await cacheManager.prefetch([`${ORIGIN}/ts/index.m3u8`]);
        const calledMs = Date.now() - since;
        const limit = Date.now() + 60000;
        // the playlist and every segment are in the index
        const key = (await cacheManager.explainKey(`${ORIGIN}/ts/index.m3u8`))
          .key;
        while (Date.now() < limit) {
          const listed = await cacheManager.dump();
          if (
            listed.some((e) => isKey(e.key, key) && e.files >= segments + 1)
          ) {
            break;
          }
          await sleep(5);
        }
        const doneAt = Date.now();
        await report({
          step: 'perf-prefetch',
          ms: doneAt - since,
          segments,
          listed: segments,
          calledMs,
        });
      }
      await report({ step: 'perf-done' });
      await report({ step: 'done' });
      setLine('done');
    };
    go().catch((error) => report({ step: 'failed', error: String(error) }));
  }, [cacheManager, run]);

  return (
    <Text style={styles.label}>{`perf ${
      run.busy ? 'busy' : 'idle'
    }: ${line}`}</Text>
  );
}

export function PerfScreen({ run }: { run: CoreOnlyRun }) {
  return (
    <CacheManagerProvider config={CONFIG}>
      <SafeAreaView style={styles.screen}>
        <PerfScenario run={run} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
