import * as React from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Settings,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  subscribeServerState,
  useProxyCacheManager,
  type CacheManager,
} from 'react-native-cache-video';

// Choose what to play. Each choice is also asked once through the provider's
// server, with the address `cacheManager.reverseProxyURL` makes for it, and the
// answer is shown. Only the package's public API is used here.
//
// The certificate check of `scripts/rust/stop-check.sh` asks for the public
// stream and the self-signed origin and reports both answers to the test origin.
// It starts when the app is launched with `-RNCV_CERT_CHECK 1` (iOS) or opened
// with `rncv://cert-check` (Android).

// `scripts/origin/server.mjs` on the development machine.
const ORIGIN = 'http://127.0.0.1:8899';
const BAD_CERTIFICATE_ORIGIN = 'https://127.0.0.1:8898';

export type Source = { id: string; label: string; uri: string };

export const SOURCES = {
  public: {
    id: 'public',
    label: 'public HTTPS',
    uri: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
  },
  mpegts: { id: 'mpegts', label: 'MPEG-TS', uri: `${ORIGIN}/ts/index.m3u8` },
  master: { id: 'master', label: 'master', uri: `${ORIGIN}/master.m3u8` },
  fmp4: { id: 'fmp4', label: 'fMP4', uri: `${ORIGIN}/fmp4/index.m3u8` },
  byterange: {
    id: 'byterange',
    label: 'byte-range',
    uri: `${ORIGIN}/byterange/index.m3u8`,
  },
  mp4: { id: 'mp4', label: 'MP4', uri: `${ORIGIN}/video.mp4` },
  badCertificate: {
    id: 'bad-certificate',
    label: 'bad certificate',
    uri: `${BAD_CERTIFICATE_ORIGIN}/ts/index.m3u8`,
  },
} satisfies Record<string, Source>;

type Answer = { status: number; reason: string };

const READY_WAIT_MS = 15000;

// Resolves with the port once the provider's server is ready.
function whenReady(): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error('the server was not ready in time'));
    }, READY_WAIT_MS);
    const unsubscribe = subscribeServerState((state) => {
      if (state.status === 'ready') {
        clearTimeout(timer);
        // never called before `unsubscribe` is assigned: the snapshot may
        // arrive at once, so defer the removal
        setTimeout(() => unsubscribe(), 0);
        resolve();
      }
    });
  });
}

// Asks the provider's server for the address the player would get. The
// secret of the core is inside that address, and the manager adds it.
async function askProxy(
  cacheManager: CacheManager,
  uri: string
): Promise<Answer> {
  try {
    await whenReady();
    const address = cacheManager.reverseProxyURL(uri);
    if (address === uri) {
      return { status: 0, reason: 'not served by the proxy' };
    }
    const response = await fetch(address);
    // an error answer of the core says why in its body
    const reason = response.ok ? '' : await response.text();
    return { status: response.status, reason };
  } catch (error) {
    return { status: 0, reason: String(error) };
  }
}

async function launchedForCertificateCheck(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    return String(Settings.get('RNCV_CERT_CHECK')) === '1';
  }
  return (await Linking.getInitialURL()) === 'rncv://cert-check';
}

async function runCertificateCheck(cacheManager: CacheManager) {
  for (const source of [SOURCES.public, SOURCES.badCertificate]) {
    const { status, reason } = await askProxy(cacheManager, source.uri);
    const query = [
      `source=${source.id}`,
      `status=${status}`,
      `reason=${encodeURIComponent(reason)}`,
    ];
    await fetch(`${ORIGIN}/rncv/report?${query.join('&')}`).catch(() => {});
  }
}

let certificateCheckStarted = false;

function SourcePicker({
  selected,
  onSelect,
}: {
  selected: Source;
  onSelect: (source: Source) => void;
}) {
  const { cacheManager } = useProxyCacheManager();
  const [state, setState] = React.useState<'empty' | 'loading' | Answer>(
    'empty'
  );
  const latest = React.useRef('');

  React.useEffect(() => {
    launchedForCertificateCheck().then((wanted) => {
      if (wanted && !certificateCheckStarted) {
        certificateCheckStarted = true;
        runCertificateCheck(cacheManager);
      }
    });
  }, [cacheManager]);

  const choose = async (source: Source) => {
    latest.current = source.id;
    onSelect(source);
    setState('loading');
    const answer = await askProxy(cacheManager, source.uri);
    if (latest.current === source.id) {
      setState(answer);
    }
  };

  let result = '';
  let resultState = 'empty';
  if (state === 'loading') {
    result = 'proxy: asking…';
    resultState = 'loading';
  } else if (state !== 'empty') {
    result = `proxy: ${state.status} ${state.reason}`;
    resultState =
      state.status >= 200 && state.status < 300 ? 'success' : 'error';
  }

  return (
    <View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        {Object.values(SOURCES).map((source) => (
          <Pressable
            key={source.id}
            testID={`source-${source.id}`}
            role="button"
            {...{
              'data-state': source.id === selected.id ? 'success' : 'idle',
            }}
            style={[
              styles.source,
              source.id === selected.id && styles.selected,
            ]}
            onPress={() => choose(source)}
          >
            <Text style={styles.label}>{source.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <Text
        testID="source-result"
        style={styles.result}
        numberOfLines={1}
        {...{ 'data-state': resultState }}
      >
        {result}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  source: { paddingHorizontal: 10, paddingVertical: 6 },
  selected: { backgroundColor: '#ddd' },
  label: { fontSize: 13, color: '#333' },
  result: { fontSize: 13, color: '#333', paddingHorizontal: 12 },
});

export default SourcePicker;
