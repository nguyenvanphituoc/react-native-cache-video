import * as React from 'react';
import {
  DeviceEventEmitter,
  Linking,
  Platform,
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
  // FreePolicy,
  HLS_CACHING_RESTART,
  LFUPolicy,
  getServerState,
  RNCV_CACHE_STATUS,
  useProxyCacheManager,
} from 'react-native-cache-video';
import Video, { type VideoRef } from 'react-native-video';
// import ListVideo from './components/VideoList';
import { badValuesRequested, callWithBadValues } from './components/BadValues';
import CacheControls from './components/CacheControls';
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

async function report(values: Record<string, string | number>) {
  const query = Object.entries(values)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  await fetch(`${ORIGIN}/rncv/report?${query}`).catch(() => {});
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

export default function App() {
  const [run, setRun] = React.useState<Run | 'bad-values' | null>();
  React.useEffect(() => {
    badValuesRequested()
      .then<Run | 'bad-values' | null>((requested) =>
        requested ? 'bad-values' : releaseRun()
      )
      .then(setRun, () => setRun(null));
  }, []);
  if (run === undefined) {
    return null;
  }
  if (run === 'bad-values') {
    return <BadValuesRun />;
  }
  return run ? <ReleaseRun core={run.core} /> : <Demo />;
}

function Demo() {
  //
  // const _freePolicyRef = React.useRef(new FreePolicy());
  const lfuPolicyRef = React.useRef(new LFUPolicy(5));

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
      key={rustPlayback ? 'rust' : 'javascript'}
      rustPlayback={rustPlayback}
      cachePolicy={lfuPolicyRef.current}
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
