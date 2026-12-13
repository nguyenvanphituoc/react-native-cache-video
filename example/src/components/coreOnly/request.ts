import { Linking, Platform, Settings } from 'react-native';
import type { CoreOnlyRun } from './shared';

export async function coreOnlyRequested(): Promise<CoreOnlyRun | null> {
  let value: (name: string) => string | undefined;
  if (Platform.OS === 'ios') {
    if (String(Settings.get('RNCV_CORE_ONLY')) !== '1') {
      return null;
    }
    value = (name) => {
      const setting = Settings.get(`RNCV_${name.toUpperCase()}`);
      return setting == null ? undefined : String(setting);
    };
  } else {
    const url = await Linking.getInitialURL();
    if (!url?.startsWith('rncv://core-only')) {
      return null;
    }
    value = (name) => url.match(new RegExp(`[?&]${name}=([^&]*)`))?.[1];
  }
  const step = value('step');
  return {
    step:
      step === 'verify' || step === 'roundtrip' || step === 'perf'
        ? step
        : 'main',
    engine: value('engine') === 'js' ? 'js' : 'core',
    removed: value('removed') === '1',
    busy: value('busy') === '1',
  };
}
