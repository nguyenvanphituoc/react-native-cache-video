import * as React from 'react';
import {
  Button,
  DeviceEventEmitter,
  Platform,
  Settings,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  getServerState,
  portGenerate,
  subscribeServerState,
  useProxyCacheManager,
  type ServerState,
} from 'react-native-cache-video';
import {
  describeOutcome,
  runStopCheck,
  type StopCheckOutcome,
} from '../stopCheck/stopCheck';

// "Run stop check" button and its result (iOS). The check also starts by itself
// when the app is launched with `-RNCV_RUN_STOP_CHECK 1`, and stores its
// outcome in user defaults for `scripts/acceptance/stop-check.sh`.

// An address reserved for documentation (RFC 5737): nothing ever answers there.
// The script passes its own silent listener with `-RNCV_STOP_CHECK_ORIGIN`.
const SILENT_ORIGIN = 'http://192.0.2.1';

const RUN_ARGUMENT = 'RNCV_RUN_STOP_CHECK';
const ORIGIN_ARGUMENT = 'RNCV_STOP_CHECK_ORIGIN';
const RESULT_KEY = 'RNCV_STOP_CHECK_RESULT';

const launchedToRun =
  Platform.OS === 'ios' && String(Settings.get(RUN_ARGUMENT)) === '1';

function StopCheck() {
  const { cacheManager } = useProxyCacheManager();
  const [server, setServer] = React.useState<ServerState>(getServerState);
  React.useEffect(() => subscribeServerState(setServer), []);

  const [running, setRunning] = React.useState(false);
  const [outcome, setOutcome] = React.useState<StopCheckOutcome | undefined>();
  const ready = server.status === 'ready';

  const run = React.useCallback(async () => {
    setRunning(true);
    setOutcome(undefined);
    // unique per run, so the proxy has no cached copy to answer with
    const name = `stop-check-${Date.now()}.m3u8`;
    const origin = Settings.get(ORIGIN_ARGUMENT) || SILENT_ORIGIN;
    let accepted: { remove: () => void } | undefined;

    const next = await runStopCheck({
      sendRequest: () =>
        fetch(cacheManager.reverseProxyURL(`${origin}/${name}`)).then(
          (response) => response.status
        ),
      waitUntilAccepted: () =>
        new Promise<void>((resolve) => {
          accepted = DeviceEventEmitter.addListener(
            'httpServerResponseReceived',
            (request: { url?: string }) => {
              if (request.url?.includes(name)) {
                resolve();
              }
            }
          );
        }),
      stopServer: () => cacheManager.disableBridgeServer(),
      startServer: () => cacheManager.enableBridgeServer(portGenerate()),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });

    accepted?.remove();
    Settings.set({ [RESULT_KEY]: JSON.stringify(next) });
    setOutcome(next);
    setRunning(false);
  }, [cacheManager]);

  const startedByArgument = React.useRef(false);
  React.useEffect(() => {
    if (launchedToRun && ready && !startedByArgument.current) {
      startedByArgument.current = true;
      run();
    }
  }, [ready, run]);

  if (Platform.OS !== 'ios') {
    return null;
  }

  let result = '';
  let resultState = 'empty';
  if (running) {
    result = 'Checking…';
    resultState = 'loading';
  } else if (outcome) {
    result = describeOutcome(outcome);
    resultState = outcome.ok ? 'success' : 'error';
  }

  return (
    <View style={styles.row}>
      <View
        testID="stop-check-button"
        role="button"
        {...{ 'data-state': running ? 'loading' : 'idle' }}
      >
        <Button
          title="Run stop check"
          disabled={!ready || running}
          onPress={run}
        />
      </View>
      <Text
        testID="stop-check-result"
        style={styles.result}
        {...{ 'data-state': resultState }}
      >
        {result}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 12, paddingVertical: 4 },
  result: { fontSize: 13, color: '#333', textAlign: 'center' },
});

export default StopCheck;
