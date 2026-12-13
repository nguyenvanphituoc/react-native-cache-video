import * as React from 'react';
import { SafeAreaView } from 'react-native';
import { CacheManagerProvider, LFUPolicy } from 'react-native-cache-video';
import { CompareScenario, type CompareRun } from '../components/Compare';
import { styles } from '../styles';
import { ORIGIN, report } from './common';

// The run of `scripts/acceptance/rust-compare.sh`, see components/Compare.tsx.
export function CompareRunScreen({ core }: CompareRun) {
  // as in the release run: the JavaScript proxy caches HLS only with a policy
  const lfuPolicyRef = React.useRef(new LFUPolicy(20));
  return (
    <CacheManagerProvider
      rustPlayback={core}
      cachePolicy={lfuPolicyRef.current}
    >
      <SafeAreaView style={styles.screen}>
        <CompareScenario core={core} origin={ORIGIN} report={report} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
