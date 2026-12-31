import * as React from 'react';
import { DeviceEventEmitter, SafeAreaView } from 'react-native';
import {
  CacheManagerProvider,
  HLS_CACHING_RESTART,
} from 'react-native-cache-video';
import CacheControls from './components/CacheControls';
import { IndexState } from './components/DemoControls';
import ReadinessIndicator from './components/ReadinessIndicator';
import SingleVideo from './components/SingleVideo';
import SourcePicker, { SOURCES, type Source } from './components/SourcePicker';
import StopCheck from './components/StopCheck';
import TimingCheck from './components/TimingCheck';
import VideoList from './components/VideoList';
import { localVideos } from './data/streams';
import { PRIVATE_HOSTS } from './runs/common';
import { styles } from './styles';
// https://res.cloudinary.com/dannykeane/video/upload/sp_full_hd/q_80:qmax_90,ac_none/v1/dk-memoji-dark.m3u8

const LATE_MOUNT_DELAY_MS = 3000;

const CONFIG = {
  cache: { maxVideos: 5 },
  origin: { allowPrivateHosts: PRIVATE_HOSTS },
};

// The scrolling list: the visible row plays and the next ones are prefetched.
export function ListDemo({ local }: { local: boolean }) {
  return (
    <CacheManagerProvider config={CONFIG}>
      <SafeAreaView style={styles.screen}>
        <ReadinessIndicator />
        <VideoList videos={local ? localVideos : undefined} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}

export function Demo({ sourceId }: { sourceId?: string }) {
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

  const [source, setSource] = React.useState<Source>(
    () =>
      Object.values(SOURCES).find((one) => one.id === sourceId) ??
      SOURCES.public
  );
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

  return (
    <CacheManagerProvider config={CONFIG}>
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
