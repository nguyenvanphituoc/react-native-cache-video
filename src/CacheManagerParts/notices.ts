import { DeviceEventEmitter } from 'react-native';
import type { RustIndexNotice } from '../Libs/rustCore';

// Notice channel (DeviceEventEmitter, as REGISTRY_UPGRADED_EVENT): which owner
// a start chose (`code: 'index-mode'`, `detail: 'core-index' | 'js-registry'`,
// with a `reason` when the index could not start), and what the index tells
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
