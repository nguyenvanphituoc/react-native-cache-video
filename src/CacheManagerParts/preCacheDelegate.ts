import { DeviceEventEmitter } from 'react-native';
import {
  isWebAddress,
  nearestFirst,
  sendAdds,
  sendWindow,
} from '../Libs/rustCore';
import type {
  PrefetchWindowChangedPayload,
  SetActiveWindowOpts,
} from '../types/type';
import { warnCoreMissing } from './playbackUrl';
import { coreMissing, coreServes, type ManagerState } from './state';

// - MARK: Pre-cache and prefetch. The Rust core does the downloads: JavaScript
// only names the addresses, and never downloads them itself.
const PREFETCH_WINDOW_CHANGED_EVENT = 'RNCV_PREFETCH_WINDOW_CHANGED';

const coreRefused = (error: unknown) =>
  console.warn(
    `react-native-cache-video: the core did not take the prefetch: ${
      (error as Error).message
    }`
  );

async function addToCore(s: ManagerState, urls: unknown[]): Promise<void> {
  const addresses = [...new Set(urls.filter(isWebAddress))];
  if (addresses.length === 0) {
    return;
  }
  if (coreMissing(s)) {
    warnCoreMissing();
    return;
  }
  if (!coreServes(s)) {
    addresses.forEach((address) => s.corePrefetch.waiting.add(address));
    return;
  }
  await sendAdds(addresses).catch(coreRefused);
}

export async function preCacheFor(s: ManagerState, url: string) {
  if (!isWebAddress(url)) {
    console.warn(
      'preCacheFor [UNSUPPORTED_URL]: only http(s) urls can be pre-cached — no-op'
    );
  }
  await addToCore(s, [url]);
  return url;
}

export async function preCacheForList(s: ManagerState, urls: string[]) {
  await addToCore(s, Array.isArray(urls) ? urls : []);
}

export function setActiveWindow(
  s: ManagerState,
  urls: string[],
  currentIndex: number,
  opts?: SetActiveWindowOpts
): PrefetchWindowChangedPayload {
  const next = nearestFirst(urls, currentIndex, opts?.ahead, opts?.behind);
  const before = s.corePrefetch.window;
  const changed = {
    enqueued: next.filter((url) => !before.includes(url)),
    cancelled: before.filter((url) => !next.includes(url)),
  };
  s.corePrefetch.window = next;
  if (opts?.segmentCount != null) {
    s.corePrefetch.segmentCount = opts.segmentCount;
  }
  DeviceEventEmitter.emit(PREFETCH_WINDOW_CHANGED_EVENT, changed);
  if (coreServes(s)) {
    sendWindow(s.corePrefetch).catch(coreRefused);
  }
  return changed;
}

/** A video that is being removed is not to be fetched again by what was kept. */
export function forgetPrefetch(s: ManagerState, url: string) {
  const prefetch = s.corePrefetch;
  prefetch.waiting.delete(url);
  prefetch.window = prefetch.window.filter((address) => address !== url);
  prefetch.sent = undefined;
}

/** Before the cache is cleared: the core's prefetch stops, and nothing kept
 * here brings a video back. */
export function stopPrefetch(s: ManagerState) {
  s.corePrefetch.window = [];
  s.corePrefetch.waiting.clear();
  s.corePrefetch.sent = undefined;
  if (coreServes(s)) {
    sendWindow(s.corePrefetch).catch(coreRefused);
  }
}

/** A new core server knows nothing: the window, then what waited for one. */
export function prefetchOnServerStart(s: ManagerState) {
  const prefetch = s.corePrefetch;
  prefetch.sent = undefined;
  if (prefetch.window.length) {
    sendWindow(prefetch).catch(coreRefused);
  }
  const waiting = [...prefetch.waiting];
  prefetch.waiting.clear();
  sendAdds(waiting).catch(coreRefused);
}
