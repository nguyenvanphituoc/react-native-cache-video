import * as React from 'react';
import { DeviceEventEmitter, Pressable, Text, View } from 'react-native';
import { INDEX_NOTICE } from '../runs/IndexRun';
import { styles } from '../styles';

// Which owner of the cache folder the last start chose: the Rust core's index
// or the JavaScript registry (the `RNCV_CACHE_INDEX_NOTICE` event).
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

const POLICIES = ['free', 'lfu', 'lfusize'] as const;

export function PolicyPicker({
  selected,
  onSelect,
}: {
  selected: (typeof POLICIES)[number];
  onSelect: (policy: (typeof POLICIES)[number]) => void;
}) {
  return (
    <View style={styles.option}>
      {POLICIES.map((policy) => (
        <Pressable
          key={policy}
          testID={`policy-${policy}`}
          accessibilityLabel={`Policy ${policy}`}
          onPress={() => onSelect(policy)}
          {...{ 'data-state': selected === policy ? 'success' : 'idle' }}
        >
          <Text style={styles.optionLabel}>
            {selected === policy ? `[${policy}]` : policy}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
