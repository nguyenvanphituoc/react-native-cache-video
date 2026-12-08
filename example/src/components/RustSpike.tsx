import * as React from 'react';
import { Button, StyleSheet, Text, View } from 'react-native';
import {
  RUST_SPIKE_IDLE,
  createRustSpikeRun,
  type RustSpikeView,
} from 'react-native-cache-video';
import Video, { type VideoRef } from 'react-native-video';

// "Play from Rust core" button (U5), readout (U6) and a player fed the Rust
// address directly (U1). Starts once by itself so a script can check it without
// taps; the button runs it again.

const CERTIFICATE_URL = 'https://example.com/';

function RustSpike() {
  const [view, setView] = React.useState<RustSpikeView>(RUST_SPIKE_IDLE);
  const player = React.useRef<VideoRef>(null);
  const current = React.useRef<ReturnType<typeof createRustSpikeRun> | null>(
    null
  );

  const run = React.useCallback(() => {
    current.current = createRustSpikeRun({
      onView: setView,
      seek: (seconds) => player.current?.seek(seconds),
      // a mark that cannot be delivered is simply missing from the server log
      request: (url) => {
        fetch(url).catch(() => {});
      },
    });
    current.current.start(CERTIFICATE_URL);
  }, []);

  const started = React.useRef(false);
  React.useEffect(() => {
    if (!started.current) {
      started.current = true;
      run();
    }
  }, [run]);

  const { source, uri } = view;
  const starting = view.readoutState === 'loading';

  return (
    <View style={styles.section}>
      <View
        testID="spike-play-button"
        role="button"
        {...{ 'data-state': starting ? 'loading' : 'idle' }}
      >
        <Button title="Play from Rust core" disabled={starting} onPress={run} />
      </View>
      <Text
        testID="spike-readout"
        style={styles.readout}
        // `text` and `video` are not in React Native's `Role` type
        {...({ 'role': 'text', 'data-state': view.readoutState } as object)}
      >
        {view.readout}
      </Text>
      <View
        testID="spike-player"
        style={styles.player}
        {...({ 'role': 'video', 'data-state': view.playerState } as object)}
      >
        {source && uri ? (
          <Video
            key={uri}
            ref={player}
            ignoreSilentSwitch="ignore"
            // Android: taking audio focus would pause the library's own demo
            disableFocus
            style={styles.video}
            source={{ uri }}
            onProgress={({ currentTime }) =>
              current.current?.progress(source, currentTime)
            }
            onError={({ error }) =>
              current.current?.error(source, JSON.stringify(error))
            }
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: 12, paddingVertical: 4 },
  readout: { fontSize: 13, color: '#333', textAlign: 'center' },
  player: { height: 160 },
  video: { flex: 1 },
});

export default RustSpike;
