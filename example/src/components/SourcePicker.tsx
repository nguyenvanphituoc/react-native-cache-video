import * as React from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Settings,
  StyleSheet,
  Text,
  TurboModuleRegistry,
  View,
} from 'react-native';
import { portGenerate, reverseProxyURL } from 'react-native-cache-video';
import type { Spec } from '../../../src/NativeCacheVideoHttpProxy';

// Choose what to play. Each choice is also asked once through the Rust core,
// with the address `reverseProxyURL` makes for it, and the answer is shown.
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

const core = TurboModuleRegistry.get<Spec>('CacheVideoHttpProxy');

// One core server for the app, started on first use.
let corePort: Promise<number> | undefined;
function startCore(): Promise<number> {
  if (!corePort) {
    corePort = core
      ? core.rustStart(portGenerate())
      : Promise.reject(new Error('no native module'));
    corePort.catch(() => {
      corePort = undefined;
    });
  }
  return corePort;
}

type Answer = { status: number; reason: string };

async function askCore(uri: string): Promise<Answer> {
  try {
    const port = await startCore();
    // read each time: another start of the core makes another secret
    const secret = await core?.rustSecret();
    const response = await fetch(reverseProxyURL(uri, port, secret));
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

async function runCertificateCheck() {
  for (const source of [SOURCES.public, SOURCES.badCertificate]) {
    const { status, reason } = await askCore(source.uri);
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
  const [state, setState] = React.useState<'empty' | 'loading' | Answer>(
    'empty'
  );
  const latest = React.useRef('');

  React.useEffect(() => {
    launchedForCertificateCheck().then((wanted) => {
      if (wanted && !certificateCheckStarted) {
        certificateCheckStarted = true;
        runCertificateCheck();
      }
    });
  }, []);

  const choose = async (source: Source) => {
    latest.current = source.id;
    onSelect(source);
    setState('loading');
    const answer = await askCore(source.uri);
    if (latest.current === source.id) {
      setState(answer);
    }
  };

  let result = '';
  let resultState = 'empty';
  if (state === 'loading') {
    result = 'core: asking…';
    resultState = 'loading';
  } else if (state !== 'empty') {
    result = `core: ${state.status} ${state.reason}`;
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
