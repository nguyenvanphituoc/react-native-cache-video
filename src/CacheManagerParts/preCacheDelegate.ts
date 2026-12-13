import { KEY_PREFIX, SIGNAL_NOT_DOWNLOAD_ACTION } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { registerIndexedFile } from './indexOwner';
import { putCachedFile, toMediaEntry } from './registry';
import { cacheFolder, type ManagerState } from './state';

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
