import * as React from 'react';
import { StyleSheet, Text } from 'react-native';
import {
  getServerState,
  subscribeServerState,
  type ServerState,
} from 'react-native-cache-video';

// Ported from example/src/components/ReadinessIndicator.tsx: shows the cache
// server state so both host apps can be checked the same way.
const DATA_STATE: Record<ServerState['status'], string> = {
  idle: 'idle',
  starting: 'loading',
  ready: 'success',
  failed: 'error',
};

function labelOf(state: ServerState): string {
  switch (state.status) {
    case 'idle':
      return 'idle';
    case 'starting':
      return 'starting…';
    case 'ready':
      return `ready :${state.port}`;
    case 'failed':
      return 'failed';
  }
}

function ReadinessIndicator() {
  const [state, setState] = React.useState<ServerState>(getServerState);

  React.useEffect(() => subscribeServerState(setState), []);

  return (
    <Text
      testID="readiness-indicator"
      role="status"
      style={styles.indicator}
      {...{ 'data-state': DATA_STATE[state.status] }}
    >
      {`cache server: ${labelOf(state)}`}
    </Text>
  );
}

const styles = StyleSheet.create({
  indicator: {
    // keep clear of the status bar / sensor area on an edge-to-edge screen
    paddingTop: 56,
    paddingHorizontal: 12,
    paddingBottom: 4,
    fontSize: 13,
    color: '#333',
    backgroundColor: '#eee',
  },
});

export default ReadinessIndicator;
