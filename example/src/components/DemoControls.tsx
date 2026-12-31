import * as React from 'react';
import { DeviceEventEmitter, Text } from 'react-native';
import { INDEX_NOTICE } from '../runs/IndexRun';
import { styles } from '../styles';

// Which owner of the cache folder the last start chose (the
// `RNCV_CACHE_INDEX_NOTICE` event).
export function IndexState() {
  const [mode, setMode] = React.useState('none');
  React.useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      INDEX_NOTICE,
      (notice: { code: string; detail: string }) => {
        if (notice.code === 'index-mode') {
          setMode(notice.detail);
        }
      }
    );
    return () => subscription.remove();
  }, []);
  return (
    <Text
      testID="index-state"
      accessibilityLabel="Cache index"
      style={styles.optionLabel}
      {...{ 'data-state': mode === 'core-index' ? 'success' : 'idle' }}
    >{`cache owner: ${mode}`}</Text>
  );
}
