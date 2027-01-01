import { DeviceEventEmitter } from 'react-native';
import {
  clearRustIndex,
  coreIndexPlan,
  startRustIndex,
} from '../Libs/rustCore';
import {
  CACHE_INDEX_NOTICE_EVENT,
  deliverNotice,
  indexUnavailable,
} from './notices';
import { cacheFolder, type ManagerState } from './state';

// - MARK: The core's index owns the cache folder
// It alone decides what the folder keeps. JavaScript deletes nothing itself,
// and a core that cannot be asked changes nothing and says so with a stable
// code.
export async function clearIndexed(s: ManagerState): Promise<void> {
  // a poll sent before this is out of date about every video
  s.rustClearedAt = ++s.rustSequence;
  const names = await clearRustIndex();
  if (!names) {
    throw indexUnavailable();
  }
}

/**
 * Opens the index, once per start. `true` when it runs; `false` when the core
 * could not open it; `undefined` when a newer start or a stop has replaced this
 * one.
 */
export async function startIndex(
  s: ManagerState,
  cycle: number
): Promise<boolean | undefined> {
  const { policy, capacity } = coreIndexPlan(s.coreConfig!.cache);
  const started = await startRustIndex(cacheFolder(), policy, capacity);
  if (cycle !== s.enableCycle) {
    return undefined;
  }
  s.indexRunning = started.started;
  s.indexPolicy = policy;
  if (!started.started) {
    s.coreIndexFailure = started.reason;
    return false;
  }
  DeviceEventEmitter.emit(CACHE_INDEX_NOTICE_EVENT, {
    id: `mode-${++s.modeSequence}`,
    code: 'index-mode',
    detail: 'core-index',
  });
  started.notices.forEach((notice) => deliverNotice(notice));
  return true;
}
