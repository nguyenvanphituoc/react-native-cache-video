import * as React from 'react';
import { DeviceEventEmitter, ImageBackground, StyleSheet } from 'react-native';
import {
  HLS_CACHING_RESTART,
  useAsyncCache,
  useIsForeground,
} from 'react-native-cache-video';
import Video from 'react-native-video';

// One row of the list: it plays while it is the visible one.
function VideoItem({
  uri,
  thumb,
  active,
}: {
  uri: string;
  thumb: string;
  active: boolean;
}) {
  const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
  const [loaded, setLoaded] = React.useState(false);
  const isForeground = useIsForeground();

  React.useEffect(() => {
    if (!active) {
      setLoaded(false);
      setVideoPlayUrlBy(undefined);
      return;
    }
    setVideoPlayUrlBy(uri);
    // a server that starts again has another address
    const listener = DeviceEventEmitter.addListener(HLS_CACHING_RESTART, () => {
      setVideoPlayUrlBy(uri);
    });
    return () => listener.remove();
  }, [active, uri, setVideoPlayUrlBy]);

  return (
    <ImageBackground
      style={styles.fill}
      source={{
        uri: thumb,
      }}
    >
      {cachedVideoUrl && (
        <Video
          ignoreSilentSwitch="ignore"
          style={loaded ? styles.fill : styles.hidden}
          resizeMode="cover"
          paused={!isForeground}
          repeat
          onLoad={() => setLoaded(true)}
          source={{ uri: cachedVideoUrl }}
        />
      )}
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { flex: 1, opacity: 0 },
});

export default VideoItem;
