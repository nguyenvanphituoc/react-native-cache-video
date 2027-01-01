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
import { PRIVATE_HOSTS } from './runs/common';
import { styles } from './styles';

const CONFIG = {
  cache: { maxVideos: 5 },
  origin: { allowPrivateHosts: PRIVATE_HOSTS },
};

// Mirrors example/src/Demo.tsx — the same demo, running through Expo prebuild / dev-client.
export function Demo({ sourceId }: { sourceId?: string }) {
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
      {/* keeps the buttons out from under the status bar */}
      <SafeAreaView style={styles.screen}>
        <ReadinessIndicator />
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
