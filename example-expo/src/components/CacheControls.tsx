import * as React from 'react';
import {
  DeviceEventEmitter,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  KEY_PREFIX,
  RNCV_CACHE_STATUS,
  useProxyCacheManager,
  type CacheStatus,
} from 'react-native-cache-video';

// Ported from example/src/components/CacheControls.tsx.
//
// The last cache status of the chosen source's playlist, and the three things
// an app can do with its cached files.

type Action = { label: string; state: 'loading' | 'success' | 'error' };

function CacheControls({ uri }: { uri: string }) {
  const { cacheManager } = useProxyCacheManager();
  const [status, setStatus] = React.useState<CacheStatus>();
  const [action, setAction] = React.useState<Action>();

  React.useEffect(() => {
    setStatus(undefined);
    let live = true;
    const subscription = DeviceEventEmitter.addListener(
      RNCV_CACHE_STATUS,
      async (event: { key: string; status: CacheStatus }) => {
        // the event names the bare hash; `explainKey` puts the prefix before
        // it and the file extension after it
        const { key } = await cacheManager.explainKey(uri);
        const hash = key.slice(KEY_PREFIX.length + 1).split('.')[0];
        if (live && hash === event.key) {
          setStatus(event.status);
        }
      }
    );
    return () => {
      live = false;
      subscription.remove();
    };
  }, [cacheManager, uri]);

  const run = async (label: string, work: () => Promise<unknown>) => {
    setAction({ label, state: 'loading' });
    try {
      await work();
      setAction({ label, state: 'success' });
    } catch (error) {
      setAction({ label, state: 'error' });
    }
  };

  const buttons = [
    { id: 'prefetch', work: () => cacheManager.preCacheFor(uri) },
    { id: 'remove', work: () => cacheManager.removeCachedVideo(uri) },
    { id: 'clear', work: () => cacheManager.clearCache() },
  ];

  return (
    <View>
      <View style={styles.row}>
        {buttons.map(({ id, work }) => (
          <Pressable
            key={id}
            testID={`cache-${id}`}
            role="button"
            {...{
              'data-state': action?.label === id ? action.state : 'idle',
            }}
            style={styles.button}
            onPress={() => run(id, work)}
          >
            <Text style={styles.label}>{id}</Text>
          </Pressable>
        ))}
      </View>
      <Text
        testID="cache-status"
        style={styles.status}
        numberOfLines={1}
        {...{ 'data-state': status ? 'success' : 'empty' }}
      >
        cache: {status ?? '-'}
        {action ? `  ${action.label}: ${action.state}` : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  button: { paddingHorizontal: 10, paddingVertical: 6 },
  label: { fontSize: 13, color: '#333' },
  status: { fontSize: 13, color: '#333', paddingHorizontal: 12 },
});

export default CacheControls;
