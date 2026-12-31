import * as React from 'react';
import {
  Button,
  DeviceEventEmitter,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  KEY_PREFIX,
  RNCV_CACHE_STATUS,
  getServerState,
  subscribeServerState,
  useAsyncCache,
  useProxyCacheManager,
  type ServerState,
} from 'react-native-cache-video';
import {
  fetchOnHeaders,
  runTimingCheck,
  type TimingOutcome,
} from '../timing/timingCheck';

// U3 "Run timing" button + U4 readout (ux-behavior ExampleApp-Timing).
// The readout shows only numbers measured in this run of the app.

type ViewState = 'idle' | 'loading' | 'success' | 'error';

function TimingCheck({ uri }: { uri: string }) {
  const [server, setServer] = React.useState<ServerState>(getServerState);
  React.useEffect(() => subscribeServerState(setServer), []);

  const { cacheManager } = useProxyCacheManager();
  const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
  React.useEffect(() => {
    if (server.status === 'ready') {
      setVideoPlayUrlBy(uri);
    }
  }, [server.status, setVideoPlayUrlBy, uri]);

  const [view, setView] = React.useState<ViewState>('idle');
  const [outcome, setOutcome] = React.useState<TimingOutcome | undefined>();

  const ready = server.status === 'ready' && cachedVideoUrl !== undefined;

  const onPress = React.useCallback(async () => {
    if (!cachedVideoUrl) {
      return;
    }
    setView('loading');
    // the status event names the key without its prefix and extension
    const { key } = await cacheManager.explainKey(uri);
    const next = await runTimingCheck(cachedVideoUrl, {
      cacheKey: key.slice(KEY_PREFIX.length + 1).split('.')[0]!,
      fetchFn: fetchOnHeaders,
      now: () => Date.now(),
      onCacheStatus: (listener) => {
        const sub = DeviceEventEmitter.addListener(RNCV_CACHE_STATUS, listener);
        return () => sub.remove();
      },
    });
    setOutcome(next);
    setView(next.ok ? 'success' : 'error');
  }, [cacheManager, cachedVideoUrl, uri]);

  let readout = '';
  let readoutState: ViewState | 'empty' = view;
  if (!ready) {
    readout = 'Server not ready';
    readoutState = 'idle';
  } else if (view === 'loading') {
    readout = 'Measuring…';
  } else if (outcome?.ok) {
    const { firstByteMs, totalMs, cache } = outcome.result;
    readout = `first byte ${firstByteMs} ms, total ${totalMs} ms, ${cache}`;
  } else if (outcome) {
    readout = outcome.message;
  } else {
    readoutState = 'empty';
  }

  return (
    <View style={styles.row}>
      <View
        testID="run-timing-button"
        role="button"
        {...{ 'data-state': view }}
      >
        <Button
          title={view === 'loading' ? 'Timing…' : 'Run timing'}
          disabled={!ready || view === 'loading'}
          onPress={onPress}
        />
      </View>
      <Text
        testID="timing-readout"
        style={styles.readout}
        {...{ 'data-state': readoutState }}
      >
        {readout}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 12, paddingVertical: 4 },
  readout: { fontSize: 13, color: '#333' },
});

export default TimingCheck;
