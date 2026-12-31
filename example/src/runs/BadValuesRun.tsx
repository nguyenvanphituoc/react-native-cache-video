import * as React from 'react';
import { SafeAreaView, Text } from 'react-native';
import {
  CacheManagerProvider,
  getServerState,
  useProxyCacheManager,
} from 'react-native-cache-video';
import { callWithBadValues } from '../components/BadValues';
import { styles } from '../styles';
import { ORIGIN, PRIVATE_HOSTS, report, waitFor } from './common';

const CONFIG = { origin: { allowPrivateHosts: PRIVATE_HOSTS } };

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

export function BadValuesRun() {
  return (
    <CacheManagerProvider config={CONFIG}>
      <SafeAreaView style={styles.screen}>
        <BadValuesScenario />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
