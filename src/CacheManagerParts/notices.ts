import { DeviceEventEmitter } from 'react-native';
import type { RustIndexNotice } from '../Libs/rustCore';

// The playlist status of the proxy's answers: a diagnostic signal, never read
// by the player.
export const CACHE_STATUS_EVENT = 'RNCV_CACHE_STATUS';
export type CacheStatus = 'HIT' | 'MISS' | 'STALE-FALLBACK';

export function emitCacheStatus(key: string, status: CacheStatus) {
  DeviceEventEmitter.emit(CACHE_STATUS_EVENT, { key, status });
}

// Notice channel (DeviceEventEmitter): that a start opened the index (`code:
// 'index-mode'`, `detail: 'core-index'`), and what the index tells
// (`index-damaged`, `index-empty`, …), each once.
export const CACHE_INDEX_NOTICE_EVENT = 'RNCV_CACHE_INDEX_NOTICE';
// `error.code` of a call that needs the core's index when none runs.
export const CACHE_INDEX_UNAVAILABLE = 'CACHE_INDEX_UNAVAILABLE';

const deliveredNoticeIds = new Set<number>();

export function clearDeliveredNotices(): void {
  deliveredNoticeIds.clear();
}

export function indexUnavailable(): Error {
  const error = new Error(
    'the Rust core has no cache index running: nothing was changed'
  ) as Error & { code: string };
  error.code = CACHE_INDEX_UNAVAILABLE;
  return error;
}

export function deliverNotice(notice: RustIndexNotice) {
  if (deliveredNoticeIds.has(notice.id)) {
    return;
  }
  deliveredNoticeIds.add(notice.id);
  DeviceEventEmitter.emit(CACHE_INDEX_NOTICE_EVENT, {
    id: notice.id,
    code: notice.code,
    detail: notice.detail,
  });
}
