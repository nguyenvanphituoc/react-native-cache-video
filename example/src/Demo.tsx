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
import StopCheck from './components/StopCheck';
import TimingCheck from './components/TimingCheck';
import { styles } from './styles';
// https://res.cloudinary.com/dannykeane/video/upload/sp_full_hd/q_80:qmax_90,ac_none/v1/dk-memoji-dark.m3u8

const LATE_MOUNT_DELAY_MS = 3000;

export function Demo() {
  //
  // Created once, so a re-render does not reset a policy.
  const [policies] = React.useState(() => ({
    free: new FreePolicy(),
    lfu: new LFUPolicy(5),
    lfusize: new LFUSizePolicy(500),
  }));
  const [policyKind, setPolicyKind] =
    React.useState<keyof typeof policies>('lfu');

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

  const [rustPlayback, setRustPlayback] = React.useState(true);

  return (
    // the key remounts the provider, so the other server starts from nothing
    <CacheManagerProvider
      key={`${rustPlayback ? 'rust' : 'javascript'}-${policyKind}`}
      rustPlayback={rustPlayback}
      cachePolicy={policies[policyKind]}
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
        {/* <ListVideo /> */}
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
