import * as React from 'react';
import {
  DeviceEventEmitter,
  SafeAreaView,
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
} from 'react-native-cache-video';
import CacheControls from './components/CacheControls';
import { IndexState, PolicyPicker } from './components/DemoControls';
import ReadinessIndicator from './components/ReadinessIndicator';
import SingleVideo from './components/SingleVideo';
import SourcePicker, { SOURCES, type Source } from './components/SourcePicker';
import { styles } from './styles';

// Mirrors example/src/App.tsx — the same demo, running through Expo prebuild / dev-client.
export function Demo() {
  // Created once, so a re-render does not reset a policy.
  const [policies] = React.useState(() => ({
    free: new FreePolicy(),
    lfu: new LFUPolicy(5),
    lfusize: new LFUSizePolicy(500),
  }));
  const [policyKind, setPolicyKind] =
    React.useState<keyof typeof policies>('lfu');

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

  const [rustPlayback, setRustPlayback] = React.useState(true);

  return (
    // the key remounts the provider, so the other server starts from nothing
    <CacheManagerProvider
      key={`${rustPlayback ? 'rust' : 'javascript'}-${policyKind}`}
      rustPlayback={rustPlayback}
      cachePolicy={policies[policyKind]}
    >
      {/* keeps the buttons out from under the status bar */}
      <SafeAreaView style={styles.screen}>
        <ReadinessIndicator />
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
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
