import * as React from 'react';
import { SafeAreaView } from 'react-native';
import { CacheManagerProvider } from 'react-native-cache-video';
import { CompareScenario, type CompareRun } from '../components/Compare';
import { styles } from '../styles';
import { ORIGIN, PRIVATE_HOSTS, report } from './common';

// room for every video of the run
const CONFIG = {
  cache: { maxVideos: 20 },
  origin: { allowPrivateHosts: PRIVATE_HOSTS },
};

// The run of `scripts/acceptance/rust-compare.sh`, see components/Compare.tsx.
export function CompareRunScreen({ core }: CompareRun) {
  return (
    <CacheManagerProvider config={CONFIG}>
      <SafeAreaView style={styles.screen}>
        <CompareScenario core={core} origin={ORIGIN} report={report} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
