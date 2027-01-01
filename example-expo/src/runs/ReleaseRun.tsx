import * as React from 'react';
import {
  DeviceEventEmitter,
  Linking,
  Platform,
  SafeAreaView,
  Settings,
  Text,
  View,
} from 'react-native';
import {
  CacheManagerProvider,
  getServerState,
  RNCV_CACHE_STATUS,
  useProxyCacheManager,
} from 'react-native-cache-video';
import Video, { type VideoRef } from 'react-native-video';
import { styles } from '../styles';
import {
  ORIGIN,
  PRIVATE_HOSTS,
  cachedFile,
  listedFiles,
  report,
  sleep,
  waitFor,
} from './common';

// The Release run of `scripts/acceptance/rust-cells.sh`: the app plays and
// seeks the local test videos by itself and reports what it saw to the test
// origin. It starts when the app is launched with `-RNCV_RUN 1` (iOS) or opened
// with `rncv://run` (Android). There is one engine: `-RNCV_CORE 0` or `?core=0`
// only changes what the run reports, which the script must not accept.

// room for every video of the run, so nothing is evicted under it
const CONFIG = {
  cache: { maxVideos: 20 },
  origin: { allowPrivateHosts: PRIVATE_HOSTS },
};

export type Run = { core: boolean };

export async function releaseRun(): Promise<Run | null> {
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
      // the playlist and the first three segments
      await listedFiles(cacheManager, ts, 4);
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
      const file = await cachedFile(cacheManager, mp4);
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

export function ReleaseRun({ core }: Run) {
  return (
    <CacheManagerProvider config={CONFIG}>
      <SafeAreaView style={styles.screen}>
        <Scenario core={core} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
