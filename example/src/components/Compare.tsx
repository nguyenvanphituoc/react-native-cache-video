// The run of `scripts/acceptance/rust-compare.sh`: five measurements of one
// server, the JavaScript proxy (`core=0`) or the Rust core (`core=1`), against
// the local test origin. It starts when the app is launched with
// `-RNCV_COMPARE 1 -RNCV_CORE <0|1>` (iOS) or opened with
// `rncv://compare?core=<0|1>` (Android), and reports each figure to the origin.
//
//   ttfb          from asking the proxy for a segment nobody has cached until
//                 its answer begins
//   js-heap       peak JavaScript heap (Hermes) while a list scrolls and
//                 videos are fetched through the proxy
//   hd-playing /  the window of playing 1080p HLS: the script that launched the
//   hd-played     app reads the process memory in it
//   start         from giving the player an address (cache empty) until it
//                 moves
//   replay-start / replay-end   a second play of the same video: what the
//                 origin is asked in this window decides the cache hit rate
import * as React from 'react';
import {
  DeviceEventEmitter,
  FlatList,
  Linking,
  Platform,
  Settings,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { getServerState, useProxyCacheManager } from 'react-native-cache-video';
import Video from 'react-native-video';

export type CompareRun = { core: boolean };

export async function compareRequested(): Promise<CompareRun | null> {
  if (Platform.OS === 'ios') {
    return String(Settings.get('RNCV_COMPARE')) === '1'
      ? { core: String(Settings.get('RNCV_CORE')) !== '0' }
      : null;
  }
  const url = await Linking.getInitialURL();
  return url?.startsWith('rncv://compare')
    ? { core: !url.includes('core=0') }
    : null;
}

type Report = (values: Record<string, string | number>) => Promise<void>;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(done: () => boolean, ms: number) {
  const limit = Date.now() + ms;
  while (!done() && Date.now() < limit) {
    await sleep(50);
  }
  return done();
}

// bytes of JavaScript heap in use, or undefined where the engine says nothing
function heapBytes(): number | undefined {
  const hermes = (
    globalThis as unknown as {
      HermesInternal?: {
        getInstrumentedStats?: () => Record<string, number>;
      };
    }
  ).HermesInternal;
  return hermes?.getInstrumentedStats?.().js_allocatedBytes;
}

const ROWS = Array.from({ length: 60 }, (_, index) => `row ${index}`);

export function CompareScenario({
  core,
  origin,
  report,
}: {
  core: boolean;
  origin: string;
  report: Report;
}) {
  const { cacheManager } = useProxyCacheManager();
  const [uri, setUri] = React.useState<string>();
  const [line, setLine] = React.useState('starting');
  const list = React.useRef<FlatList<string>>(null);
  const moved = React.useRef({ time: 0, error: '' });
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    let jsRequests = 0;

    // plays `path` until `seconds`; the milliseconds until it first moved
    const play = async (path: string, seconds: number) => {
      setUri(undefined);
      await sleep(500);
      moved.current = { time: 0, error: '' };
      const begun = Date.now();
      setUri(cacheManager.reverseProxyURL(`${origin}/${path}`));
      const first = await waitFor(() => moved.current.time > 0, 30000);
      const startMs = Date.now() - begun;
      await waitFor(() => moved.current.time >= seconds, 30000);
      setUri(undefined);
      return { startMs, ok: first && moved.current.error === '' };
    };

    const run = async () => {
      await waitFor(() => getServerState().status === 'ready', 30000);
      DeviceEventEmitter.addListener('httpServerResponseReceived', () => {
        jsRequests += 1;
      });
      await report({
        step: 'start',
        core: core ? 1 : 0,
        state: getServerState().status,
        port: getServerState().port ?? 0,
      });
      await cacheManager.clearCache();
      await report({ step: 'cleared' });

      // 1. time to first byte of a segment that is not cached
      const begun = Date.now();
      const response = await fetch(
        cacheManager.reverseProxyURL(`${origin}/hd/seg000.ts`)
      );
      const ttfb = Date.now() - begun;
      await response.arrayBuffer();
      await report({ step: 'ttfb', ms: ttfb, status: response.status });

      // 2. JavaScript heap while a list scrolls and videos are fetched
      setLine('scrolling');
      let peak = heapBytes() ?? 0;
      let scrolling = true;
      const sampler = setInterval(() => {
        peak = Math.max(peak, heapBytes() ?? 0);
      }, 100);
      const scroller = (async () => {
        for (let step = 1; scrolling; step += 1) {
          list.current?.scrollToOffset({ offset: step * 40 });
          await sleep(100);
        }
      })();
      for (const path of ['ts/index.m3u8', 'fmp4/index.m3u8']) {
        await cacheManager.preCacheFor(`${origin}/${path}`);
      }
      for (let index = 0; index < 5; index += 1) {
        const name = `ts/seg${String(index).padStart(3, '0')}.ts`;
        const answer = await fetch(
          cacheManager.reverseProxyURL(`${origin}/${name}`)
        );
        await answer.arrayBuffer();
      }
      await sleep(1500);
      scrolling = false;
      await scroller;
      clearInterval(sampler);
      await report({
        step: 'js-heap',
        bytes: peak,
        measured: heapBytes() === undefined ? 0 : 1,
      });

      // 3. 1080p HLS: the script reads the memory of the process in this window
      setLine('hd');
      await cacheManager.clearCache();
      await report({ step: 'hd-playing' });
      const hd = await play('hd/index.m3u8', 8);
      await report({ step: 'hd-played', ok: hd.ok ? 1 : 0 });

      // 4. start time, empty cache; 5. the same video again, for the hit rate
      setLine('start');
      await cacheManager.clearCache();
      await sleep(500);
      const first = await play('ts/index.m3u8', 9);
      await report({
        step: 'start-time',
        ms: first.startMs,
        ok: first.ok ? 1 : 0,
      });
      await sleep(1500);
      await report({ step: 'replay-start' });
      const again = await play('ts/index.m3u8', 9);
      await report({ step: 'replay-end', ok: again.ok ? 1 : 0 });

      await report({ step: 'done', jsRequests });
      setLine('done');
    };
    run().catch((error) => report({ step: 'failed', error: String(error) }));
  }, [cacheManager, core, origin, report]);

  return (
    <View style={styles.screen}>
      <Text style={styles.label}>{`compare ${
        core ? 'core' : 'js'
      }: ${line}`}</Text>
      <FlatList
        ref={list}
        style={styles.list}
        data={ROWS}
        keyExtractor={(row) => row}
        renderItem={({ item }) => <Text style={styles.row}>{item}</Text>}
      />
      {uri !== undefined && (
        <Video
          style={styles.video}
          resizeMode="contain"
          source={{ uri }}
          progressUpdateInterval={250}
          onProgress={({ currentTime }) => {
            moved.current.time = currentTime;
          }}
          onError={(event) => {
            moved.current.error = JSON.stringify(event.error).slice(0, 200);
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#000' },
  label: { color: '#fff', padding: 8 },
  list: { height: 80 },
  row: { color: '#fff', height: 40 },
  video: { flex: 1 },
});
