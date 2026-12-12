// The host apps' screen for the Rust core as the only engine. It shows the
// server state and port, the live log (`onLog`), the index list (`dump`), the
// buttons Prefetch, Clear, Dump and Explain key, a switch that keeps the
// JavaScript thread busy, and a banner for a refused configuration
// (`CORE_MISSING`, `OPTION_REMOVED`, ...). The cache holds 2 videos and a
// policy function of the app picks the victims.
//
// This file is the same in `example/` and `example-expo/`: both apps pass the
// same `config`. It starts when the app is launched with `-RNCV_CORE_ONLY 1`
// (iOS) or opened with `rncv://core-only` (Android); see
// `scripts/acceptance/rust-only.sh`. Settings (iOS) or query parameters
// (Android):
//
//   step      main (default: plays, evicts, busy, back and forth) | verify
//             (after a kill: the cache is still there and plays again) |
//             roundtrip (an eviction request measured, nothing else)
//   removed   1: `delegate` is passed to `configure`, the banner shows
//             `OPTION_REMOVED`
//   busy      1: the JavaScript thread is kept busy from the start
//
// The run reports what it saw to the test origin of the development machine;
// run by hand, it is the screen of the same name.
import * as React from 'react';
import {
  AppState,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  Settings,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import {
  CacheManagerProvider,
  LFUPolicy,
  getServerState,
  subscribeServerState,
  useProxyCacheManager,
  type CoreCandidate,
  type CoreConfig,
  type CoreDumpEntry,
  type CoreEvictionRequest,
  type CoreLogEvent,
  type ServerState,
} from 'react-native-cache-video';
import Video from 'react-native-video';

// `scripts/origin/server.mjs` on the development machine.
const ORIGIN = 'http://127.0.0.1:8899';
// the cache holds this many videos
export const MAX_VIDEOS = 2;
// the core waits this long for the policy
const EVICTION_TIMEOUT_MS = 2000;
// the JavaScript thread is kept busy this long, longer than the timeout
const BUSY_MS = 6000;

export type CoreOnlyRun = {
  step: 'main' | 'verify' | 'roundtrip' | 'perf';
  /** perf only: the engine that serves, the core or the JavaScript proxy */
  engine: 'core' | 'js';
  removed: boolean;
  busy: boolean;
};

export async function coreOnlyRequested(): Promise<CoreOnlyRun | null> {
  let value: (name: string) => string | undefined;
  if (Platform.OS === 'ios') {
    if (String(Settings.get('RNCV_CORE_ONLY')) !== '1') {
      return null;
    }
    value = (name) => {
      const setting = Settings.get(`RNCV_${name.toUpperCase()}`);
      return setting == null ? undefined : String(setting);
    };
  } else {
    const url = await Linking.getInitialURL();
    if (!url?.startsWith('rncv://core-only')) {
      return null;
    }
    value = (name) => url.match(new RegExp(`[?&]${name}=([^&]*)`))?.[1];
  }
  const step = value('step');
  return {
    step:
      step === 'verify' || step === 'roundtrip' || step === 'perf'
        ? step
        : 'main',
    engine: value('engine') === 'js' ? 'js' : 'core',
    removed: value('removed') === '1',
    busy: value('busy') === '1',
  };
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(done: () => boolean, ms = 30000): Promise<boolean> {
  const limit = Date.now() + ms;
  while (!done() && Date.now() < limit) {
    await sleep(100);
  }
  return done();
}

// A proxy address of the Rust core carries its secret, which no log may hold.
const withoutSecret = (value: string | number) =>
  String(value).replace(/(__rncv_secret=)[0-9a-f]+/g, '$1hidden');

async function report(values: Record<string, string | number>) {
  const query = Object.entries(values)
    .map(
      ([name, value]) => `${name}=${encodeURIComponent(withoutSecret(value))}`
    )
    .join('&');
  await fetch(`${ORIGIN}/rncv/report?${query}`).catch(() => {});
}

// `explainKey` and `dump` spell a key the same way.
const isKey = (owner: string, key: string) => owner === key;

// The N40 loop: nothing in it yields until the time is up.
function blockJavaScript(ms: number) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // busy
  }
}

// The one configuration of both host apps.
function coreOnlyConfig(
  onLog: (event: CoreLogEvent) => void,
  onPolicy: (request: CoreEvictionRequest, victims: string[]) => void,
  extra: Record<string, unknown> = {}
): CoreConfig {
  return {
    cache: {
      maxVideos: MAX_VIDEOS,
      // the policy of the app: the largest video goes first (the built-in
      // policy would take the one used longest ago)
      chooseVictims: (candidates: CoreCandidate[], request) => {
        const need = Math.max(1, request.entries - request.capacity);
        const victims = [...candidates]
          .sort((a, b) => b.size - a.size)
          .slice(0, need)
          .map((candidate) => candidate.key);
        onPolicy(request, victims);
        return victims;
      },
    },
    prefetch: { window: 3, concurrency: 1, runInBackground: true },
    keyRules: [{ rule: 'dropParams', params: ['token'] }],
    logging: {
      level: 'info',
      ringSize: 256,
      evictionTimeoutMs: EVICTION_TIMEOUT_MS,
      onLog,
    },
    ...extra,
  };
}

type Banner = { code: string; message: string };

const VIDEOS = [
  `${ORIGIN}/ts/index.m3u8`,
  `${ORIGIN}/fmp4/index.m3u8`,
  `${ORIGIN}/byterange/index.m3u8`,
];
const MP4 = `${ORIGIN}/video.mp4`;

type Shown = {
  log: CoreLogEvent[];
  dump: CoreDumpEntry[];
  explain: string;
};

function Panel({
  run,
  shown,
  banner,
  config,
}: {
  run: CoreOnlyRun;
  shown: React.MutableRefObject<Shown>;
  banner?: Banner;
  config: CoreConfig;
}) {
  const { cacheManager } = useProxyCacheManager();
  const [state, setState] = React.useState<ServerState>(getServerState);
  const [uri, setUri] = React.useState<string>();
  const [line, setLine] = React.useState('starting');
  const [busy, setBusy] = React.useState(run.busy);
  const [view, setView] = React.useState<Shown>(shown.current);
  const player = React.useRef({ time: 0, error: '' });
  const started = React.useRef(false);

  const show = React.useCallback(
    (patch: Partial<Shown>) => {
      shown.current = { ...shown.current, ...patch };
      setView(shown.current);
    },
    [shown]
  );
  React.useEffect(() => subscribeServerState(setState), []);
  // the log arrives from outside this component: show what the holder has
  React.useEffect(() => {
    const timer = setInterval(() => {
      if (shown.current !== view) {
        setView(shown.current);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [shown, view]);

  // U13: the switch keeps the JavaScript thread busy, 800 ms of every 850
  React.useEffect(() => {
    if (!busy) {
      return;
    }
    let live = true;
    const tick = () => {
      if (!live) {
        return;
      }
      blockJavaScript(800);
      setTimeout(tick, 50);
    };
    const timer = setTimeout(tick, 50);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [busy]);

  const dump = React.useCallback(async () => {
    const entries = await cacheManager.dump();
    show({ dump: entries });
    return entries;
  }, [cacheManager, show]);

  const explain = React.useCallback(async () => {
    const key = await cacheManager.explainKey(`${VIDEOS[0]}?token=abc&a=1`);
    const same = await cacheManager.explainKey(`${VIDEOS[0]}?a=1`);
    const text = `key ${key.key} rule ${
      key.rule ?? 'none'
    } (same key without the token: ${key.key === same.key ? 'yes' : 'no'})`;
    show({ explain: text });
    return { key, same, text };
  }, [cacheManager, show]);

  // plays `address` until it moves and reports it
  const play = React.useCallback(
    async (name: string, address: string, seconds = 3) => {
      setLine(name);
      setUri(undefined);
      await sleep(500);
      const now = { time: 0, error: '' };
      player.current = now;
      setUri(address);
      const ok =
        (await waitFor(() => now.time >= seconds || now.error !== '')) &&
        now.error === '';
      await report({
        step: 'played',
        source: name,
        ok: ok ? 1 : 0,
        at: now.time.toFixed(1),
        error: now.error,
      });
      setUri(undefined);
      await sleep(500);
      return ok;
    },
    []
  );

  // the core took `urls`, and the index stopped changing for about a second
  const prefetchAll = React.useCallback(
    async (urls: string[]) => {
      const taken = await cacheManager.prefetch(urls);
      const limit = Date.now() + 40000;
      let last = '';
      let still = 0;
      while (Date.now() < limit && still < 4) {
        await sleep(300);
        const entries = await cacheManager.dump();
        const now = entries.map((e) => `${e.key}:${e.files}`).join(',');
        still = now === last && now !== '' ? still + 1 : 0;
        last = now;
      }
      return { taken, finished: still >= 4 };
    },
    [cacheManager]
  );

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
  ]);

  return (
    <ScrollView style={styles.screen}>
      <Text
        testID="core-state"
        accessibilityLabel="Core server state"
        style={styles.label}
        {...{
          'data-state':
            state.status === 'ready'
              ? 'success'
              : state.status === 'failed'
              ? 'error'
              : 'loading',
        }}
      >{`core ${state.status}${
        state.port ? ` :${state.port}` : ''
      } (${line})`}</Text>
      {banner && (
        <Text
          testID="core-banner"
          accessibilityLabel="Core banner"
          style={styles.banner}
          {...{ 'data-state': 'error' }}
        >{`${banner.code}: ${banner.message}`}</Text>
      )}
      <View style={styles.row}>
        <Pressable
          testID="btn-prefetch"
          accessibilityLabel="Prefetch"
          style={styles.button}
          onPress={() => {
            cacheManager.prefetch(VIDEOS).catch(() => {});
          }}
        >
          <Text style={styles.label}>Prefetch</Text>
        </Pressable>
        <Pressable
          testID="btn-clear"
          accessibilityLabel="Clear"
          style={styles.button}
          onPress={() => {
            cacheManager
              .clear()
              .then(dump)
              .catch(() => {});
          }}
        >
          <Text style={styles.label}>Clear</Text>
        </Pressable>
        <Pressable
          testID="btn-dump"
          accessibilityLabel="Dump"
          style={styles.button}
          onPress={() => {
            dump().catch(() => {});
          }}
        >
          <Text style={styles.label}>Dump</Text>
        </Pressable>
        <Pressable
          testID="btn-explain"
          accessibilityLabel="Explain key"
          style={styles.button}
          onPress={() => {
            explain().catch(() => {});
          }}
        >
          <Text style={styles.label}>Explain key</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Keep the JS thread busy</Text>
        <Switch
          testID="busy-switch"
          accessibilityLabel="Keep the JS thread busy"
          value={busy}
          onValueChange={setBusy}
          {...{ 'data-state': busy ? 'success' : 'idle' }}
        />
      </View>
      <Text testID="explain-text" style={styles.small}>
        {view.explain || 'explainKey: not asked'}
      </Text>
      <Text
        style={styles.label}
      >{`index: ${view.dump.length} of ${MAX_VIDEOS}`}</Text>
      <View testID="index-list">
        {view.dump.map((entry) => (
          <Text key={entry.key} style={styles.small}>
            {`${entry.key.slice(0, 40)} ${entry.size} B, ${
              entry.files
            } files, used ${entry.count}`}
          </Text>
        ))}
      </View>
      <Text style={styles.label}>{`log: ${view.log.length} events`}</Text>
      <View testID="log-list">
        {view.log.slice(-12).map((event, index) => (
          <Text key={`${event.ts}-${index}`} style={styles.small}>
            {`${event.level} ${event.event}`}
          </Text>
        ))}
      </View>
      {uri !== undefined && (
        <Video
          style={styles.video}
          resizeMode="contain"
          source={{ uri }}
          progressUpdateInterval={250}
          onProgress={({ currentTime }) => {
            player.current.time = currentTime;
          }}
          onError={(event) => {
            player.current.error = JSON.stringify(event.error).slice(0, 200);
          }}
        />
      )}
    </ScrollView>
  );
}

// what the policy was asked and what it answered, and the app's own states
const policyCalls = {
  current: [] as { id: number; victims: string[] }[],
};
const appStates = { current: [] as string[] };

// How often a figure of `perf` is taken in one launch.
const PERF_RUNS = 3;
// The JavaScript thread of a `perf` run is blocked this long of every 100 ms.
const PERF_BUSY_MS = 80;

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
    const core = run.engine === 'core';
    const empty = () =>
      core
        ? cacheManager.clear().then(() => undefined)
        : cacheManager.clearCache();
    const go = async () => {
      await waitFor(() => getServerState().status === 'ready');
      await report({
        step: 'perf-start',
        engine: run.engine,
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
      const segmentUrls = segmentNames.map((name) => `${ORIGIN}/ts/${name}`);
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
        // the segments that are written, and when the last one was
        let written = segments;
        let doneAt = 0;
        let calledMs = 0;
        if (core) {
          await cacheManager.prefetch([`${ORIGIN}/ts/index.m3u8`]);
          calledMs = Date.now() - since;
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
          doneAt = Date.now();
        } else {
          await cacheManager.preCacheFor(`${ORIGIN}/ts/index.m3u8`);
          calledMs = Date.now() - since;
          // the call may return before the files are written, and it caches
          // the first segments only: count the files that exist and take the
          // time of the last one that appeared
          written = 0;
          doneAt = Date.now();
          const limit = Date.now() + 10000;
          while (Date.now() < limit && Date.now() - doneAt < 400) {
            const found = await Promise.all(
              segmentUrls.map((url) => cacheManager.getCachedFileAsync(url))
            );
            const now = found.filter((path) => path !== undefined).length;
            if (now !== written) {
              written = now;
              doneAt = Date.now();
            }
            await sleep(5);
          }
        }
        await report({
          step: 'perf-prefetch',
          ms: doneAt - since,
          segments: written,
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
    <Text style={styles.label}>{`perf ${run.engine} ${
      run.busy ? 'busy' : 'idle'
    }: ${line}`}</Text>
  );
}

function PerfScreen({ run }: { run: CoreOnlyRun }) {
  // the JavaScript proxy caches HLS only with a policy: room for every video
  const [policy] = React.useState(() => new LFUPolicy(20));
  const core = run.engine === 'core';
  return (
    <CacheManagerProvider
      config={
        core
          ? { cache: { maxVideos: 20 }, logging: { level: 'info' } }
          : { legacyJsProxy: true }
      }
      cachePolicy={core ? undefined : policy}
    >
      <SafeAreaView style={styles.screen}>
        <PerfScenario run={run} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

export function CoreOnlyScreen({ run }: { run: CoreOnlyRun }) {
  if (run.step === 'perf') {
    return <PerfScreen run={run} />;
  }
  return <MainScreen run={run} />;
}

function MainScreen({ run }: { run: CoreOnlyRun }) {
  const shown = React.useRef<Shown>({ log: [], dump: [], explain: '' });
  const [banner, setBanner] = React.useState<Banner>();

  // before the provider mounts, so no event is missed
  const [config] = React.useState(() =>
    coreOnlyConfig(
      (event) => {
        shown.current = {
          ...shown.current,
          log: [...shown.current.log, event].slice(-500),
        };
      },
      (request, victims) => {
        policyCalls.current.push({ id: request.id, victims });
      },
      // U14: a removed option is refused and the banner says so
      run.removed ? { delegate: { didEvictHandler: () => {} } } : {}
    )
  );
  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      appStates.current.push(next);
    });
    return () => subscription.remove();
  }, []);
  React.useEffect(() => {
    if (!banner) {
      return;
    }
    report({ step: 'start', state: 'refused', engine: 'core' }).then(() =>
      report({
        step: 'banner',
        code: banner.code,
        message: banner.message,
      }).then(() => report({ step: 'done' }))
    );
  }, [banner]);

  return (
    <CacheManagerProvider
      config={config}
      onConfigError={(error) =>
        setBanner({ code: String(error.code), message: error.message })
      }
    >
      <SafeAreaView style={styles.screen}>
        <Panel run={run} shown={shown} banner={banner} config={config} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  button: { padding: 6 },
  label: { fontSize: 13, color: '#333' },
  small: { fontSize: 11, color: '#333', paddingHorizontal: 12 },
  banner: {
    fontSize: 13,
    color: '#fff',
    backgroundColor: '#b00020',
    padding: 8,
  },
  video: { height: 160 },
});
