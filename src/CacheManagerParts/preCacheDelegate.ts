import { DeviceEventEmitter } from 'react-native';
import { KEY_PREFIX, SIGNAL_NOT_DOWNLOAD_ACTION } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import {
  isWebAddress,
  nearestFirst,
  sendAdds,
  sendWindow,
} from '../Libs/rustCore';
import type { PreCacheProvider } from '../Provider/PreCacheProvider';
import {
  PREFETCH_WINDOW_CHANGED_EVENT,
  type PrefetchWindowChangedPayload,
  type SetActiveWindowOpts,
} from '../Provider/prefetch/types';
import { registerIndexedFile } from './indexOwner';
import { putCachedFile, toMediaEntry, warnCoreMissing } from './registry';
import {
  cacheFolder,
  coreMissing,
  coreServes,
  usesCore,
  type ManagerState,
} from './state';

// - MARK: Pre-cache and prefetch. With the Rust core as the engine it does the
// downloads: JavaScript only names the addresses, and never falls back to
// downloading them itself.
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
  if (!usesCore(s)) {
    return s.preCache?.preCacheFor(url);
  }
  if (!isWebAddress(url)) {
    console.warn(
      'preCacheFor [UNSUPPORTED_URL]: only http(s) urls can be pre-cached — no-op'
    );
  }
  await addToCore(s, [url]);
  return url;
}

export async function preCacheForList(s: ManagerState, urls: string[]) {
  if (!usesCore(s)) {
    await s.preCache?.preCacheForList(urls);
    return;
  }
  await addToCore(s, Array.isArray(urls) ? urls : []);
}

export function setActiveWindow(
  s: ManagerState,
  urls: string[],
  currentIndex: number,
  opts?: SetActiveWindowOpts
): PrefetchWindowChangedPayload | undefined {
  if (!usesCore(s)) {
    // the instance is always a `PreCacheProvider`; `?.` keeps this a no-op for
    // a `PreCacheInterface` with no `prefetchWindow`
    return (s.preCache as PreCacheProvider)?.prefetchWindow?.setActiveWindow(
      urls,
      currentIndex,
      opts
    );
  }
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

// - MARK: PreCacheDelegate
export async function onCachingPlaylistSource(
  s: ManagerState,
  forUrl: string,
  data: any,
  folder: string
) {
  const key = CacheKeyPolicy.keyFor(forUrl);
  const cacheKeyStr = CacheKeyPolicy.filePathFor(forUrl, folder, KEY_PREFIX);

  if (s.indexMode) {
    // verified and on the disk (or to be written): the index lists it
    if (data && data !== SIGNAL_NOT_DOWNLOAD_ACTION) {
      await s.storage.write(cacheKeyStr, data);
    }
    await registerIndexedFile(s, forUrl, cacheKeyStr);
    return;
  }

  if (data === SIGNAL_NOT_DOWNLOAD_ACTION) {
    // this fetch from exist check
    // silently save to cache
    // because it pre-cache
    s.memoryCache?.syncCache(key, toMediaEntry(cacheKeyStr));
  } else {
    // this download and need manually save
    // new file downloaded
    if (data) {
      await s.storage.write(cacheKeyStr, data);
    }

    putCachedFile(s, forUrl, cacheFolder(s));
  }
}

// Consistency note: the registry is keyed by `CacheKeyPolicy.keyFor` (not the
// raw url), matching putCachedFile/getCachedFile — `contain` must hash
// `forKey` the same way or membership checks silently mismatch.
export function contain(s: ManagerState, forKey: string) {
  const key = CacheKeyPolicy.keyFor(forKey);
  return s.memoryCache ? s.memoryCache?.has(key) : false;
}
