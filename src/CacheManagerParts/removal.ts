import type { CacheEntry } from '../types/type';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { FileBucket } from '../Libs/fileSystem';
import { bumpGeneration } from '../Libs/pinGenerationGuard';
import { coreError, removeUrlInCore } from '../Libs/rustCore';
import { clearIndexed, removeIndexed } from './indexOwner';
import { indexUnavailable } from './notices';
import { forgetPrefetch, stopPrefetch } from './preCacheDelegate';
import { getCachedFileAsync, registryKeys } from './registry';
import { cancelRustWrites, deleteRustFiles, unlinkIfThere } from './rustSync';
import {
  cacheFolder,
  coreServes,
  fileNameOf,
  usesCore,
  type ManagerState,
} from './state';

// With the core as the engine it deletes; JavaScript touches no file. A core
// that cannot be asked changes nothing and says so.
async function removeInCore(s: ManagerState, url: string): Promise<void> {
  if (typeof url !== 'string' || url === '') {
    throw coreError('INVALID_ARGUMENT', 'url: expected a non-empty string', {
      field: 'url',
    });
  }
  forgetPrefetch(s, url);
  if (s.configFailure) {
    throw s.configFailure;
  }
  if (!coreServes(s)) {
    throw indexUnavailable();
  }
  await removeUrlInCore(url);
}

export async function clearCache(s: ManagerState): Promise<void> {
  if (usesCore(s)) {
    stopPrefetch(s);
    if (s.configFailure) {
      throw s.configFailure;
    }
    return clearIndexed(s);
  }
  if (s.indexMode) {
    return clearIndexed(s);
  }
  // Sent first: the core stops writing before anything is deleted.
  const cancelled = s.usingRustCore ? cancelRustWrites(s, '', true) : undefined;
  // TASK-010 (UC-RemoveCacheAsset step 2): bump every registered key's
  // generation and cancel every in-flight download BEFORE the existing
  // full-directory wipe — repeats step 1's bumpGeneration+cancel for every
  // key currently in the registry. `disableBridgeServer`'s own
  // full-teardown cancelAllTask is unchanged; this ADDS per-clear
  // cancellation, it does not replace it.
  registryKeys(s).forEach((key) => bumpGeneration(key));
  s.sessionTask?.cancelAllTask();

  // Clear memory cache and policy
  if (s.memoryCache) {
    s.memoryCache?.clear();
  }

  if (cancelled) {
    await cancelled;
  }

  // Clear all files from cache directory
  const cacheDir = s.storage.getBucketFolder(FileBucket.cache);
  await s.storage.clearDirectory(cacheDir);
}

export async function removeCachedVideo(
  s: ManagerState,
  url: string
): Promise<void> {
  if (usesCore(s)) {
    return removeInCore(s, url);
  }
  // UC-NormalizeCacheKey consistency: the registry is keyed by
  // CacheKeyPolicy.keyFor(url) (matches putCachedFile/getCachedFile) — the
  // old `originURL.href` derivation here would silently miss the entry
  // once the keying scheme changed.
  const key = CacheKeyPolicy.keyFor(url);

  if (s.indexMode) {
    return removeIndexed(s, url, key);
  }

  // TASK-010 (UC-RemoveCacheAsset step 1b-c): bump generation THEN cancel
  // any in-flight download for this key BEFORE unlinking/unregistering —
  // closes README:216's cancel gap. Runs unconditionally (even for a key
  // with no registry entry yet, e.g. an in-flight download that hasn't
  // verified/registered — a download can be pinned/downloading before its
  // asset is registered): bumpGeneration on an unseen key just starts its
  // generation counter, and cancelTask on a URL with no in-flight task is
  // already a documented no-op (session.ts:53-62) — this is what closes
  // the no-resurrection race even when the download raced registration.
  bumpGeneration(key);
  s.sessionTask?.cancelTask(url);

  // The core stops writing this video before any of its files is deleted.
  const named = s.usingRustCore
    ? await cancelRustWrites(
        s,
        fileNameOf(CacheKeyPolicy.filePathFor(url, cacheFolder(s), KEY_PREFIX)),
        true
      )
    : [];

  if (!s.memoryCache) {
    await deleteRustFiles(s, named);
    return;
  }

  // First get the cached file path
  const cachedPath = await getCachedFileAsync(s, url, cacheFolder(s));
  // TASK-009 retargeted didEvictHandler from a bare filePath string to the
  // full CacheEntry (kind-branching) — captured BEFORE syncCache removes
  // it below.
  const entry = s.memoryCache.get(key);

  // Clean up memory cache/policy regardless of file existence
  s.memoryCache.syncCache(key);

  // If we had a cached path, try to delete the file(s).
  if (cachedPath && entry) {
    try {
      await didEvictHandler(s, key, entry);
    } catch (error) {
      // Still succeeded in cleaning cache/policy even if file deletion failed
    }
  }

  if (named.length) {
    await deleteRustFiles(s, named);
  }
}

// TASK-009 (UC-EvictCacheAsset step 4): branches on `entry.kind`, not the
// old `isHLSUrl(key)` string sniff — `key` here is a normalized
// CacheKeyPolicy hash, not a URL, so the old check silently never matched.
// `media`: unlink the one file. `hls`: unlink the playlist AND every
// segment together — the whole asset leaves in one eviction pass, never
// partially (INV-01).
//
// isEvictable(key)/bumpGeneration(key) (TASK-005) already gate/precede
// eviction from the POLICY side (MemoryCacheLFUSizePolicy.onEvict) — by the
// time this runs, the candidate has been confirmed evictable and its
// generation bumped (closing the eviction half of the no-resurrection
// guard); this only unlinks whatever the policy already selected.
export async function didEvictHandler(
  s: ManagerState,
  key: string,
  entry?: CacheEntry
) {
  if (!key || !entry) {
    return;
  }

  if (entry.kind === 'hls') {
    // The core stops writing it first, and names what the index may not
    // list yet.
    const named = s.usingRustCore
      ? await cancelRustWrites(s, fileNameOf(entry.playlistPath), false)
      : [];
    await Promise.all([
      s.storage.unlinkFile(entry.playlistPath),
      ...entry.segmentPaths.map((segmentPath) =>
        s.storage.unlinkFile(segmentPath)
      ),
    ]);
    // TASK-006 (UC-RangedCacheHitContentRange step 6, INV-05): the GC
    // tie-in — every segment path this eviction removes from disk also
    // loses its SegmentTotalLengthRecord entry, so the side map never
    // accumulates stale per-segment totals for files that no longer
    // exist. A path with no recorded total is a no-op Map#delete, not a
    // crash (TASK-006 empty-state AC).
    entry.segmentPaths.forEach((segmentPath) => {
      s.segmentTotalLengths.delete(segmentPath);
    });
    if (named.length) {
      await unlinkIfThere(
        s,
        named.map((name) => cacheFolder(s) + name)
      );
    }
  } else {
    await s.storage.unlinkFile(entry.path);
  }
}
