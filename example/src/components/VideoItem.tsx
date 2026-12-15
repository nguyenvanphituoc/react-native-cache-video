import * as React from 'react';
import { ImageBackground, StyleSheet } from 'react-native';
import { useAsyncCache, useIsForeground } from 'react-native-cache-video';
import Video from 'react-native-video';

function Component(
  { uri, thumb }: { uri: string; thumb: string },
  ref: React.Ref<unknown> | undefined
) {
  const { setVideoPlayUrlBy, cachedVideoUrl } = useAsyncCache();
  const [shouldDisplay, setDisplay] = React.useState(false);
  const isForeground = useIsForeground();

  React.useImperativeHandle(ref, () => ({
    setDisplay: (display: boolean) => {
      if (display) {
        setVideoPlayUrlBy(uri);
      } else {
        setDisplay(false);
        setVideoPlayUrlBy(undefined);
      }
    },
  }));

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
          style={shouldDisplay ? styles.fill : styles.hidden}
          resizeMode="cover"
          paused={!isForeground}
          onLoad={() => setDisplay(true)}
          //
          source={{
            // uri: uri,
            uri: cachedVideoUrl,
          }}
        />
      )}
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { flex: 1, opacity: 0 },
});

export default React.forwardRef(Component);
