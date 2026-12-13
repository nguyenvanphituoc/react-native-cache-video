import * as React from 'react';
import { AppState, SafeAreaView } from 'react-native';
import { CacheManagerProvider } from 'react-native-cache-video';
import { Panel } from './Panel';
import {
  appStates,
  coreOnlyConfig,
  policyCalls,
  type Banner,
  type Shown,
} from './config';
import { report, type CoreOnlyRun } from './shared';
import { styles } from './styles';

export function MainScreen({ run }: { run: CoreOnlyRun }) {
  const shown = React.useRef<Shown>({ log: [], dump: [], explain: '' });
  const [banner, setBanner] = React.useState<Banner>();

  // before the provider mounts, so no event is missed
  const [config] = React.useState(() =>
    coreOnlyConfig(
      (event) => {
        shown.current = {
          ...shown.current,
          log: [...shown.current.log, event].slice(-500),
        };
      },
      (request, victims) => {
        policyCalls.current.push({ id: request.id, victims });
      },
      // U14: a removed option is refused and the banner says so
      run.removed ? { delegate: { didEvictHandler: () => {} } } : {}
    )
  );
  React.useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      appStates.current.push(next);
    });
    return () => subscription.remove();
  }, []);
  React.useEffect(() => {
    if (!banner) {
      return;
    }
    report({ step: 'start', state: 'refused', engine: 'core' }).then(() =>
      report({
        step: 'banner',
        code: banner.code,
        message: banner.message,
      }).then(() => report({ step: 'done' }))
    );
  }, [banner]);

  return (
    <CacheManagerProvider
      config={config}
      onConfigError={(error) =>
        setBanner({ code: String(error.code), message: error.message })
      }
    >
      <SafeAreaView style={styles.screen}>
        <Panel run={run} shown={shown} banner={banner} config={config} />
      </SafeAreaView>
    </CacheManagerProvider>
  );
}
