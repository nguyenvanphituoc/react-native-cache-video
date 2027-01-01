import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

export const useIsForeground = (): boolean => {
  const [isForeground, setIsForeground] = useState(true);

  useEffect(() => {
    const onChange = (state: AppStateStatus): void => {
      // iOS is `inactive` under Control Center, the app switcher or a system
      // dialog, with the app still running: only `background` leaves it.
      if (state === 'active' || state === 'background') {
        setIsForeground(state === 'active');
      }
    };
    const listener = AppState.addEventListener('change', onChange);
    return () => listener.remove();
  }, [setIsForeground]);

  return isForeground;
};
