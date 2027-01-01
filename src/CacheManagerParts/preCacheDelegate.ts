import { DeviceEventEmitter } from 'react-native';
import {
  explainKeyInCore,
  isWebAddress,
  nearestFirst,
  prefetchIdle,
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

/** Addresses the core took, until it is done with them. */
export function keepForRestart(s: ManagerState, addresses: string[]) {
  const prefetch = s.corePrefetch;
  const call = ++prefetch.calls;
  addresses.forEach((address) => prefetch.added.set(address, call));
}

async function addToCore(s: ManagerState, urls: unknown[]): Promise<void> {
  const addresses = [...new Set(urls.filter(isWebAddress))];
  if (addresses.length === 0) {
    return;
  }
  if (coreMissing(s)) {
    warnCoreMissing();
    return;
  }
  // Kept even while a server runs: the next one knows nothing of them.
  keepForRestart(s, addresses);
  if (!coreServes(s)) {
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
  prefetch.added.delete(url);
  prefetch.window = prefetch.window.filter((address) => address !== url);
  prefetch.sent = undefined;
}

/** As `forgetPrefetch`, for a video named by its key. */
export async function forgetPrefetchKey(s: ManagerState, key: string) {
  const { added } = s.corePrefetch;
  await Promise.all(
    [...added.keys()].map(async (address) => {
      const explained = await explainKeyInCore(address).catch(() => undefined);
      if (explained?.key === key) {
        added.delete(address);
      }
    })
  );
}

/** Forgets the addresses the core is done with: it is done with all that were
 * sent before it says nothing is left. */
export async function settlePrefetch(s: ManagerState) {
  const { added } = s.corePrefetch;
  if (added.size === 0) {
    return;
  }
  const sent = [...added];
  if (!(await prefetchIdle())) {
    return;
  }
  sent.forEach(([address, call]) => {
    // one given again since has not been answered for
    if (added.get(address) === call) {
      added.delete(address);
    }
  });
}

/** Before the cache is cleared: the core's prefetch stops, and nothing kept
 * here brings a video back. */
export function stopPrefetch(s: ManagerState) {
  s.corePrefetch.window = [];
  s.corePrefetch.added.clear();
  s.corePrefetch.sent = undefined;
  if (coreServes(s)) {
    sendWindow(s.corePrefetch).catch(coreRefused);
  }
}

/** A new core server knows nothing: the window, then what is not done. */
export function prefetchOnServerStart(s: ManagerState) {
  const prefetch = s.corePrefetch;
  prefetch.sent = undefined;
  if (prefetch.window.length) {
    sendWindow(prefetch).catch(coreRefused);
  }
  // call by call, as they were given: the core takes the newest list first
  const byCall = new Map<number, string[]>();
  prefetch.added.forEach((call, address) =>
    byCall.set(call, [...(byCall.get(call) ?? []), address])
  );
  [...byCall.keys()]
    .sort((a, b) => a - b)
    .forEach((call) => sendAdds(byCall.get(call)!).catch(coreRefused));
}
