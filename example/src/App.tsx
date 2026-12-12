import * as React from 'react';
import {
  DeviceEventEmitter,
  Linking,
  Platform,
  Pressable,
  SafeAreaView,
  Settings,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import {
  CacheManagerProvider,
  FreePolicy,
  HLS_CACHING_RESTART,
  LFUPolicy,
  LFUSizePolicy,
  getServerState,
  setDefaultCacheKeyPolicy,
  RNCV_CACHE_STATUS,
  useProxyCacheManager,
} from 'react-native-cache-video';
import Video, { type VideoRef } from 'react-native-video';
// import ListVideo from './components/VideoList';
import { badValuesRequested, callWithBadValues } from './components/BadValues';
import CacheControls from './components/CacheControls';
import {
  CoreOnlyScreen,
  coreOnlyRequested,
  type CoreOnlyRun,
} from './components/CoreOnlyPanel';
import {
  CompareScenario,
  compareRequested,
  type CompareRun,
} from './components/Compare';
import ReadinessIndicator from './components/ReadinessIndicator';
import SingleVideo from './components/SingleVideo';
import SourcePicker, { SOURCES, type Source } from './components/SourcePicker';
import StopCheck from './components/StopCheck';
import TimingCheck from './components/TimingCheck';
// https://res.cloudinary.com/dannykeane/video/upload/sp_full_hd/q_80:qmax_90,ac_none/v1/dk-memoji-dark.m3u8

const LATE_MOUNT_DELAY_MS = 3000;

// The Release run of `scripts/acceptance/rust-cells.sh`: the app plays and
// seeks the local test videos by itself and reports what it saw to the test
// origin. It starts when the app is launched with `-RNCV_RUN 1` (iOS) or opened
// with `rncv://run` (Android). `-RNCV_CORE 0` or `?core=0` runs it with the
// option off, which the run must not accept.

type Run = { core: boolean };

async function releaseRun(): Promise<Run | null> {
  if (Platform.OS === 'ios') {
    return String(Settings.get('RNCV_RUN')) === '1'
      ? { core: String(Settings.get('RNCV_CORE')) !== '0' }
      : null;
  }
  const url = await Linking.getInitialURL();
  return url?.startsWith('rncv://run')
    ? { core: !url.includes('core=0') }
    : null;
}

// `scripts/origin/server.mjs` on the development machine.
const ORIGIN = 'http://127.0.0.1:8899';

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

// The Release run of `scripts/acceptance/rust-index.sh`: one step of the cache
// index checks, started with `-RNCV_INDEX <step>` (iOS) or `rncv://index?step=<step>`
// (Android), with `core` (the `rustPlayback` option, 0 or 1), `extractor` (1
// sets a `urlKeyExtractor`), `policy` (free, lfu or lfusize) and `limit` (the
// policy's capacity). The app reports what it saw to the test origin.
//
//   seed     the default proxy (option off) caches videos with its registry
//   upgrade  the option on: the same videos play with no request to the origin
//   limit    a new video grows the cache past its limit while the JavaScript thread is blocked
//   kill     a slow download is left running for the script to kill the process
//   verify   the next start after the kill

type IndexStep = 'seed' | 'upgrade' | 'limit' | 'kill' | 'verify';
type IndexArgs = {
  step: IndexStep;
  core: boolean;
  extractor: boolean;
  policy: 'free' | 'lfu' | 'lfusize';
  limit: number;
};

const INDEX_STEPS = ['seed', 'upgrade', 'limit', 'kill', 'verify'];
// The notice each start sends: which owner of the cache folder it chose.
const INDEX_NOTICE = 'RNCV_CACHE_INDEX_NOTICE';
const indexNotice = { mode: 'none', reason: '' };

async function indexRun(): Promise<IndexArgs | null> {
  let value: (name: string) => string | undefined;
  if (Platform.OS === 'ios') {
    value = (name) => {
      const setting = Settings.get(
        name === 'step' ? 'RNCV_INDEX' : `RNCV_${name.toUpperCase()}`
      );
      return setting == null ? undefined : String(setting);
    };
  } else {
    const url = await Linking.getInitialURL();
    if (!url?.startsWith('rncv://index')) {
      return null;
    }
    value = (name) => url.match(new RegExp(`[?&]${name}=([^&]*)`))?.[1];
  }
  const step = value('step');
  if (!step || !INDEX_STEPS.includes(step)) {
    return null;
  }
  const policy = value('policy');
  const args: IndexArgs = {
    step: step as IndexStep,
    core: value('core') !== '0',
    extractor: value('extractor') === '1',
    policy: policy === 'free' || policy === 'lfusize' ? policy : 'lfu',
    limit: Number(value('limit') ?? 20) || 20,
  };
  // before the provider mounts, so no notice is missed
  DeviceEventEmitter.addListener(
    INDEX_NOTICE,
    (notice: { code: string; detail: string; reason?: string }) => {
      if (notice.code === 'index-mode') {
        indexNotice.mode = notice.detail;
        indexNotice.reason = notice.reason ?? '';
      }
    }
  );
  if (args.extractor) {
    setDefaultCacheKeyPolicy({ urlKeyExtractor: (url) => url });
  }
  return args;
}

const policyOf = ({ policy, limit }: IndexArgs) =>
  policy === 'free'
    ? new FreePolicy()
    : policy === 'lfusize'
    ? new LFUSizePolicy(limit)
    : new LFUPolicy(limit);

function IndexScenario({
  args,
  leave,
}: {
  args: IndexArgs;
  leave: () => Promise<void>;
}) {
  const { cacheManager } = useProxyCacheManager();
  const [uri, setUri] = React.useState<string>();
  const [line, setLine] = React.useState('starting');
  const player = React.useRef<VideoRef>(null);
  const seen = React.useRef({ time: 0, sought: false, error: '' });
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const note = (step: string, values: Record<string, string | number> = {}) =>
      report({ step: `ix-${step}`, run: args.step, ...values });

    // Plays `address` to 3 seconds, then seeks to 13 and plays on.
    const play = async (source: string, address: string) => {
      setLine(source);
      setUri(undefined);
      await sleep(500);
      const now = { time: 0, sought: false, error: '' };
      seen.current = now;
      setUri(address);
      let ok = await waitFor(() => now.time >= 2 || now.error !== '');
      if (ok && !now.error) {
        await waitFor(() => now.time >= 3);
        player.current?.seek(13);
        ok =
          (await waitFor(() => now.sought && now.time >= 14.5)) && !now.error;
      } else {
        ok = false;
      }
      await note('played', {
        source,
        ok: ok ? 1 : 0,
        at: now.time.toFixed(1),
        seek: now.sought ? 1 : 0,
        error: now.error,
      });
      setUri(undefined);
      await sleep(1500);
    };

    const run = async () => {
      await waitFor(() => getServerState().status === 'ready');
      // a start that chose its owner has sent the notice by now
      await waitFor(() => indexNotice.mode !== 'none', 3000);
      const { status, port } = getServerState();
      await note('start', {
        core: args.core ? 1 : 0,
        extractor: args.extractor ? 1 : 0,
        policy: args.policy,
        limit: args.limit,
        state: status,
        port: port ?? 0,
        mode: indexNotice.mode,
        reason: indexNotice.reason,
      });
      const playlist = (path: string) =>
        cacheManager.reverseProxyURL(`${ORIGIN}/${path}`);
      const mp4 = `${ORIGIN}/video.mp4`;

      if (args.step === 'seed' || args.step === 'upgrade') {
        await play('mpegts', playlist('ts/index.m3u8'));
        await play('byterange', playlist('byterange/index.m3u8'));
        if (args.step === 'seed') {
          await cacheManager.preCacheFor(mp4);
        }
        const file = await cacheManager.getCachedFileAsync(mp4);
        await play('mp4', file ?? '');
        if (args.step === 'seed') {
          // the registry is written when the provider stops
          await leave();
        }
      } else if (args.step === 'limit') {
        const now = { time: 0, sought: false, error: '' };
        seen.current = now;
        setLine('limit');
        setUri(playlist('fmp4/index.m3u8'));
        await waitFor(() => now.time >= 1 || now.error !== '', 8000);
        await note('blocking', { error: now.error });
        await sleep(300);
        // JavaScript does nothing for 40 s; the player and the core go on
        const until = Date.now() + 40000;
        while (Date.now() < until) {
          // busy
        }
        await note('unblocked');
      } else if (args.step === 'kill') {
        setLine('kill');
        setUri(playlist('hd/index.m3u8'));
        await note('downloading');
        await sleep(120000);
      } else {
        await sleep(8000);
      }
      await note('done');
      setLine('done');
    };
    run().catch((error) => report({ step: 'ix-failed', error: String(error) }));
  }, [cacheManager, args, leave]);

  return (
    <View style={styles.screen}>
      <Text style={styles.optionLabel}>{`index run: ${line}`}</Text>
      {uri !== undefined && (
        <Video
          key={line}
          ref={player}
          style={styles.screen}
          resizeMode="contain"
          source={{ uri }}
          progressUpdateInterval={250}
          onProgress={({ currentTime }) => {
            seen.current.time = currentTime;
          }}
          onSeek={() => {
            seen.current.sought = true;
          }}
          onError={(event) => {
            seen.current.error = JSON.stringify(event.error).slice(0, 200);
          }}
        />
      )}
    </View>
  );
}

function IndexRunScreen({ args }: { args: IndexArgs }) {
  const [policy] = React.useState(() => policyOf(args));
  const [gone, setGone] = React.useState(false);
  const leave = React.useCallback(async () => {
    setGone(true);
    await sleep(3000);
  }, []);
  if (gone) {
    return null;
  }
  return (
    <CacheManagerProvider rustPlayback={args.core} cachePolicy={policy}>
      <SafeAreaView style={styles.screen}>
        <IndexScenario args={args} leave={leave} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

// Which owner of the cache folder the last start chose: the Rust core's index
// or the JavaScript registry (the `RNCV_CACHE_INDEX_NOTICE` event).
function IndexState() {
  const [mode, setMode] = React.useState('none');
  React.useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      INDEX_NOTICE,
      (notice: { code: string; detail: string }) => {
        if (notice.code === 'index-mode') {
          setMode(notice.detail);
        }
      }
    );
    return () => subscription.remove();
  }, []);
  return (
    <Text
      testID="index-state"
      accessibilityLabel="Cache index"
      style={styles.optionLabel}
      {...{ 'data-state': mode === 'core-index' ? 'success' : 'idle' }}
    >{`cache owner: ${mode}`}</Text>
  );
}

const POLICIES = ['free', 'lfu', 'lfusize'] as const;

function PolicyPicker({
  selected,
  onSelect,
}: {
  selected: (typeof POLICIES)[number];
  onSelect: (policy: (typeof POLICIES)[number]) => void;
}) {
  return (
    <View style={styles.option}>
      {POLICIES.map((policy) => (
        <Pressable
          key={policy}
          testID={`policy-${policy}`}
          accessibilityLabel={`Policy ${policy}`}
          onPress={() => onSelect(policy)}
          {...{ 'data-state': selected === policy ? 'success' : 'idle' }}
        >
          <Text style={styles.optionLabel}>
            {selected === policy ? `[${policy}]` : policy}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function Scenario({ core }: Run) {
  const { cacheManager } = useProxyCacheManager();
  const [uri, setUri] = React.useState<string>();
  const [line, setLine] = React.useState('starting');
  const player = React.useRef<VideoRef>(null);
  const seen = React.useRef({ time: 0, sought: false, error: '' });
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;
    const statuses: string[] = [];
    DeviceEventEmitter.addListener(
      RNCV_CACHE_STATUS,
      (event: { status: string }) => statuses.push(event.status)
    );

    // Plays `address` to `until` seconds, seeks to 13 and plays on.
    const play = async (step: string, address: string, until = 3) => {
      setLine(step);
      setUri(undefined);
      await sleep(500);
      const now = { time: 0, sought: false, error: '' };
      seen.current = now;
      statuses.length = 0;
      setUri(address);
      let ok = await waitFor(() => now.time >= 2 || now.error !== '');
      if (ok && !now.error) {
        await report({ step: 'playing', source: step });
        ok = await waitFor(() => now.time >= until);
        player.current?.seek(13);
        ok =
          (await waitFor(() => now.sought && now.time >= 14.5)) &&
          ok &&
          !now.error;
      } else {
        ok = false;
      }
      await report({
        step: 'played',
        source: step,
        ok: ok ? 1 : 0,
        at: now.time.toFixed(1),
        seek: now.sought ? 1 : 0,
        error: now.error,
        statuses: statuses.join(','),
        address,
      });
      setUri(undefined);
      // what was written last is listed in the index before the next step
      await sleep(1500);
    };

    const run = async () => {
      await waitFor(() => getServerState().status === 'ready');
      const { status, port } = getServerState();
      // registered once the server runs: a stopping one drops all listeners
      let jsRequests = 0;
      DeviceEventEmitter.addListener('httpServerResponseReceived', () => {
        jsRequests += 1;
      });
      await report({
        step: 'start',
        core: core ? 1 : 0,
        state: status,
        port: port ?? 0,
      });

      const playlist = (path: string) =>
        cacheManager.reverseProxyURL(`${ORIGIN}/${path}`);
      for (const [step, path] of [
        ['master', 'master.m3u8'],
        ['mpegts', 'ts/index.m3u8'],
        ['fmp4', 'fmp4/index.m3u8'],
        ['byterange', 'byterange/index.m3u8'],
      ] as const) {
        await play(step, playlist(path), 9);
      }

      const ts = `${ORIGIN}/ts/index.m3u8`;
      await cacheManager.clearCache();
      await report({ step: 'cleared' });
      await cacheManager.preCacheFor(ts);
      await report({ step: 'prefetched' });
      await play('after-prefetch', playlist('ts/index.m3u8'));
      await cacheManager.removeCachedVideo(ts);
      await report({ step: 'removed' });
      await play('after-remove', playlist('ts/index.m3u8'));
      await cacheManager.clearCache();
      await report({ step: 'cleared-again' });
      await play('after-clear', playlist('ts/index.m3u8'));
      await fetch(`${ORIGIN}/__mode?set=stopped`);
      await play('offline', playlist('ts/index.m3u8'));
      await fetch(`${ORIGIN}/__mode?set=normal`);

      const mp4 = `${ORIGIN}/video.mp4`;
      await cacheManager.preCacheFor(mp4);
      const file = await cacheManager.getCachedFileAsync(mp4);
      await play('mp4', file ?? '');

      for (const [source, address] of [
        ['public', 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'],
        ['bad-certificate', 'https://127.0.0.1:8898/ts/index.m3u8'],
      ] as const) {
        let answer = { status: 0, reason: '' };
        try {
          const response = await fetch(cacheManager.reverseProxyURL(address));
          answer = {
            status: response.status,
            reason: response.ok ? '' : await response.text(),
          };
        } catch (error) {
          answer = { status: 0, reason: String(error) };
        }
        await report({ step: 'certificate', source, ...answer });
      }

      await report({ step: 'done', jsRequests });
      setLine('done');
    };
    run().catch((error) => report({ step: 'failed', error: String(error) }));
  }, [cacheManager, core]);

  return (
    <View style={styles.screen}>
      <Text style={styles.optionLabel}>{`release run: ${line}`}</Text>
      {uri !== undefined && (
        <Video
          key={line}
          ref={player}
          style={styles.screen}
          resizeMode="contain"
          source={{ uri }}
          progressUpdateInterval={250}
          onProgress={({ currentTime }) => {
            seen.current.time = currentTime;
          }}
          onSeek={() => {
            seen.current.sought = true;
          }}
          onError={(event) => {
            seen.current.error = JSON.stringify(event.error).slice(0, 200);
          }}
        />
      )}
    </View>
  );
}

function ReleaseRun({ core }: Run) {
  // room for every video of the run, so nothing is evicted under it
  const lfuPolicyRef = React.useRef(new LFUPolicy(20));
  return (
    <CacheManagerProvider
      rustPlayback={core}
      cachePolicy={lfuPolicyRef.current}
    >
      <SafeAreaView style={styles.screen}>
        <Scenario core={core} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

// The run of `scripts/acceptance/rust-bad-values.sh`: bad values to the core,
// then one playlist through it to show that it still serves.
function BadValuesScenario() {
  const { cacheManager } = useProxyCacheManager();
  const [line, setLine] = React.useState('running');
  const started = React.useRef(false);

  React.useEffect(() => {
    if (started.current) {
      return;
    }
    started.current = true;

    const run = async () => {
      await waitFor(() => getServerState().status === 'ready');
      const { status, port } = getServerState();
      await report({ step: 'start', state: status, port: port ?? 0 });
      await callWithBadValues((values) =>
        report({ step: 'bad-value', ...values })
      );
      const address = cacheManager.reverseProxyURL(`${ORIGIN}/ts/index.m3u8`);
      const answer = await fetch(address).then(
        (response) => response.status,
        () => 0
      );
      await report({ step: 'served', status: answer, address });
      await report({ step: 'done' });
      setLine('done');
    };
    run().catch((error) => report({ step: 'failed', error: String(error) }));
  }, [cacheManager]);

  return <Text style={styles.optionLabel}>{`bad values: ${line}`}</Text>;
}

function BadValuesRun() {
  return (
    <CacheManagerProvider rustPlayback>
      <SafeAreaView style={styles.screen}>
        <BadValuesScenario />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

// The run of `scripts/acceptance/rust-compare.sh`, see components/Compare.tsx.
function CompareRunScreen({ core }: CompareRun) {
  // as in the release run: the JavaScript proxy caches HLS only with a policy
  const lfuPolicyRef = React.useRef(new LFUPolicy(20));
  return (
    <CacheManagerProvider
      rustPlayback={core}
      cachePolicy={lfuPolicyRef.current}
    >
      <SafeAreaView style={styles.screen}>
        <CompareScenario core={core} origin={ORIGIN} report={report} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

type Mode =
  | { kind: 'bad-values' }
  | { kind: 'core-only'; run: CoreOnlyRun }
  | { kind: 'compare'; run: CompareRun }
  | { kind: 'index'; args: IndexArgs }
  | { kind: 'release'; run: Run }
  | { kind: 'demo' };

async function modeRequested(): Promise<Mode> {
  if (await badValuesRequested()) {
    return { kind: 'bad-values' };
  }
  const coreOnly = await coreOnlyRequested();
  if (coreOnly) {
    return { kind: 'core-only', run: coreOnly };
  }
  const compare = await compareRequested();
  if (compare) {
    return { kind: 'compare', run: compare };
  }
  const index = await indexRun();
  if (index) {
    return { kind: 'index', args: index };
  }
  const run = await releaseRun();
  return run ? { kind: 'release', run } : { kind: 'demo' };
}

export default function App() {
  const [mode, setMode] = React.useState<Mode>();
  React.useEffect(() => {
    modeRequested().then(setMode, () => setMode({ kind: 'demo' }));
  }, []);
  if (mode === undefined) {
    return null;
  }
  if (mode.kind === 'bad-values') {
    return <BadValuesRun />;
  }
  if (mode.kind === 'core-only') {
    return <CoreOnlyScreen run={mode.run} />;
  }
  if (mode.kind === 'compare') {
    return <CompareRunScreen core={mode.run.core} />;
  }
  if (mode.kind === 'index') {
    return <IndexRunScreen args={mode.args} />;
  }
  return mode.kind === 'release' ? (
    <ReleaseRun core={mode.run.core} />
  ) : (
    <Demo />
  );
}

function Demo() {
  //
  // Created once, so a re-render does not reset a policy.
  const [policies] = React.useState(() => ({
    free: new FreePolicy(),
    lfu: new LFUPolicy(5),
    lfusize: new LFUSizePolicy(500),
  }));
  const [policyKind, setPolicyKind] =
    React.useState<keyof typeof policies>('lfu');

  // U2 / RULE-02 demo: a second indicator instance mounts AFTER the server is
  // (typically) already ready — it must still show `ready :<port>` instantly,
  // the visible issue #6 proof (late-subscriber delivery, no missed event).
  const [showLateIndicator, setShowLateIndicator] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(
      () => setShowLateIndicator(true),
      LATE_MOUNT_DELAY_MS
    );
    return () => clearTimeout(timer);
  }, []);

  const [source, setSource] = React.useState<Source>(SOURCES.public);
  const sourceChosen = React.useRef(false);
  const chooseSource = (next: Source) => {
    sourceChosen.current = true;
    setSource(next);
  };
  React.useEffect(() => {
    // the remounted player asks for its address on this event
    if (sourceChosen.current) {
      DeviceEventEmitter.emit(HLS_CACHING_RESTART);
    }
  }, [source]);

  // return <ListVideo />;

  const [rustPlayback, setRustPlayback] = React.useState(false);

  return (
    // the key remounts the provider, so the other server starts from nothing
    <CacheManagerProvider
      key={`${rustPlayback ? 'rust' : 'javascript'}-${policyKind}`}
      rustPlayback={rustPlayback}
      cachePolicy={policies[policyKind]}
    >
      {/* keeps the readiness text out from under the status bar */}
      <SafeAreaView style={styles.screen}>
        <ReadinessIndicator />
        {showLateIndicator && (
          <ReadinessIndicator
            testID="readiness-indicator-late"
            prefix="late mount"
          />
        )}
        <StopCheck />
        <TimingCheck uri="https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8" />
        {/* TEMP (validation probe): SingleVideo isolates proxy playback from the
            list's paging state race — revert to <ListVideo /> after validation */}
        <View style={styles.option}>
          <Text style={styles.optionLabel}>Rust playback</Text>
          <Switch
            testID="rust-playback"
            accessibilityLabel="Rust playback"
            value={rustPlayback}
            onValueChange={setRustPlayback}
            {...{ 'data-state': rustPlayback ? 'success' : 'idle' }}
          />
        </View>
        <PolicyPicker selected={policyKind} onSelect={setPolicyKind} />
        <IndexState />
        <SourcePicker selected={source} onSelect={chooseSource} />
        <CacheControls uri={source.uri} />
        <SingleVideo
          key={source.id}
          uri={source.uri}
          thumb={
            'https://storage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg'
          }
        />
        {/* <ListVideo /> */}
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
  },
  optionLabel: { fontSize: 13, color: '#333' },
});
