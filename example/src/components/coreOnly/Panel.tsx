import * as React from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import type { CoreConfig } from 'react-native-cache-video';
import Video from 'react-native-video';
import { VIDEOS, type Banner, type Shown } from './config';
import { MAX_VIDEOS } from './shared';
import { styles } from './styles';
import type { CoreOnlyRun } from './shared';
import { useCoreOnlyScenario } from './useCoreOnlyScenario';
import { usePanelActions } from './usePanelActions';

export function Panel({
  run,
  shown,
  banner,
  config,
}: {
  run: CoreOnlyRun;
  shown: React.MutableRefObject<Shown>;
  banner?: Banner;
  config: CoreConfig;
}) {
  const actions = usePanelActions(run, shown);
  const {
    cacheManager,
    state,
    uri,
    line,
    busy,
    setBusy,
    view,
    player,
    dump,
    explain,
  } = actions;
  useCoreOnlyScenario({ run, shown, banner, config, actions });

  return (
    <ScrollView style={styles.screen}>
      <Text
        testID="core-state"
        accessibilityLabel="Core server state"
        style={styles.label}
        {...{
          'data-state':
            state.status === 'ready'
              ? 'success'
              : state.status === 'failed'
              ? 'error'
              : 'loading',
        }}
      >{`core ${state.status}${
        state.port ? ` :${state.port}` : ''
      } (${line})`}</Text>
      {banner && (
        <Text
          testID="core-banner"
          accessibilityLabel="Core banner"
          style={styles.banner}
          {...{ 'data-state': 'error' }}
        >{`${banner.code}: ${banner.message}`}</Text>
      )}
      <View style={styles.row}>
        <Pressable
          testID="btn-prefetch"
          accessibilityLabel="Prefetch"
          style={styles.button}
          onPress={() => {
            cacheManager.prefetch(VIDEOS).catch(() => {});
          }}
        >
          <Text style={styles.label}>Prefetch</Text>
        </Pressable>
        <Pressable
          testID="btn-clear"
          accessibilityLabel="Clear"
          style={styles.button}
          onPress={() => {
            cacheManager
              .clear()
              .then(dump)
              .catch(() => {});
          }}
        >
          <Text style={styles.label}>Clear</Text>
        </Pressable>
        <Pressable
          testID="btn-dump"
          accessibilityLabel="Dump"
          style={styles.button}
          onPress={() => {
            dump().catch(() => {});
          }}
        >
          <Text style={styles.label}>Dump</Text>
        </Pressable>
        <Pressable
          testID="btn-explain"
          accessibilityLabel="Explain key"
          style={styles.button}
          onPress={() => {
            explain().catch(() => {});
          }}
        >
          <Text style={styles.label}>Explain key</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Text style={styles.label}>Keep the JS thread busy</Text>
        <Switch
          testID="busy-switch"
          accessibilityLabel="Keep the JS thread busy"
          value={busy}
          onValueChange={setBusy}
          {...{ 'data-state': busy ? 'success' : 'idle' }}
        />
      </View>
      <Text testID="explain-text" style={styles.small}>
        {view.explain || 'explainKey: not asked'}
      </Text>
      <Text
        style={styles.label}
      >{`index: ${view.dump.length} of ${MAX_VIDEOS}`}</Text>
      <View testID="index-list">
        {view.dump.map((entry) => (
          <Text key={entry.key} style={styles.small}>
            {`${entry.key.slice(0, 40)} ${entry.size} B, ${
              entry.files
            } files, used ${entry.count}`}
          </Text>
        ))}
      </View>
      <Text style={styles.label}>{`log: ${view.log.length} events`}</Text>
      <View testID="log-list">
        {view.log.slice(-12).map((event, index) => (
          <Text key={`${event.ts}-${index}`} style={styles.small}>
            {`${event.level} ${event.event}`}
          </Text>
        ))}
      </View>
      {uri !== undefined && (
        <Video
          style={styles.video}
          resizeMode="contain"
          source={{ uri }}
          progressUpdateInterval={250}
          onProgress={({ currentTime }) => {
            player.current.time = currentTime;
          }}
          onError={(event) => {
            player.current.error = JSON.stringify(event.error).slice(0, 200);
          }}
        />
      )}
    </ScrollView>
  );
}
