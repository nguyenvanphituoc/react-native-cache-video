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
  FreePolicy,
  LFUPolicy,
  LFUSizePolicy,
  getServerState,
  setDefaultCacheKeyPolicy,
  useProxyCacheManager,
} from 'react-native-cache-video';
import Video, { type VideoRef } from 'react-native-video';
import { styles } from '../styles';
import { ORIGIN, report, sleep, waitFor } from './common';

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
export type IndexArgs = {
  step: IndexStep;
  core: boolean;
  extractor: boolean;
  policy: 'free' | 'lfu' | 'lfusize';
  limit: number;
};

const INDEX_STEPS = ['seed', 'upgrade', 'limit', 'kill', 'verify'];
// The notice each start sends: which owner of the cache folder it chose.
export const INDEX_NOTICE = 'RNCV_CACHE_INDEX_NOTICE';
const indexNotice = { mode: 'none', reason: '' };

export async function indexRun(): Promise<IndexArgs | null> {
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

export function IndexRunScreen({ args }: { args: IndexArgs }) {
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
