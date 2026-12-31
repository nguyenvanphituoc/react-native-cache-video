import { DeviceEventEmitter } from 'react-native';
import type {
  CacheEntry,
  MemoryCachePolicyInterface,
  SegmentTotalLengthRecord,
} from '../types/type';
import { FALLBACK_WARNINGS, KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { isTempCachePath, tempCachePathFor } from '../Libs/fileSystem';
import { lookupInCore } from '../Libs/rustCore';
import { MemoryCacheProvider } from '../Provider/MemoryCacheProvider';
import {
  cacheFolder,
  coreMissing,
  coreServes,
  localFileUrl,
  usesCore,
  type ManagerState,
} from './state';

export const warnCoreMissing = () =>
  console.warn(FALLBACK_WARNINGS.CORE_MISSING);

// With the core as the engine only the core knows what it holds. Anything it
// cannot say is a miss: the caller plays the origin.
async function cachedInCore(
  s: ManagerState,
  url: string
): Promise<string | undefined> {
  if (coreMissing(s)) {
    warnCoreMissing();
    return undefined;
  }
  if (!coreServes(s)) {
    return undefined;
  }
  try {
    return (await lookupInCore(url)).path;
  } catch (_error) {
    return undefined;
  }
}

// - MARK: Asset registry v2 (TASK-004, UC-IngestHlsPlaylist/UC-EvictCacheAsset)
// `version: 2` is the first version-tagged persisted-registry format — any
// prior (untagged, today's real on-disk shape) document is discarded
// wholesale, never migrated (R6/RH5). Written at the single point the final
// on-disk document is assembled (saveCacheToStorage) rather than duplicated
// inside MemoryCacheProvider.export(), so there is exactly one source of
// truth for what "the persisted document" contains.
export const REGISTRY_VERSION = 2;

// RNCV_* DeviceEventEmitter convention (matches CACHE_ENTRY_DISCARDED_EVENT /
// HLS_CACHING_RESTART / SERVER_START_FAILED_EVENT in Utils/constants.ts).
export const REGISTRY_UPGRADED_EVENT = 'RNCV_REGISTRY_UPGRADED';

// UC-NormalizeCacheKey: `key` (the memory-cache identity) and `cacheKeyStr`
// (the disk path) both derive from CacheKeyPolicy — a CDN re-sign of
// `forKey` folds to the SAME `key`.
// TASK-004: builds/refreshes a `media`-kind CacheEntry for `forKey` — existing
// bytes/generation/pinCount are preserved across a re-put of the same key.
export function toMediaEntry(path: string, existing?: CacheEntry): CacheEntry {
  return {
    kind: 'media',
    path,
    bytes: existing?.bytes ?? 0,
    generation: existing?.generation ?? 0,
    pinCount: existing?.pinCount ?? 0,
  };
}

// Public accessor contract is unchanged (string | undefined — every
// existing caller, including useAsyncCache, expects a playable local
// path): the registry's internal value is now the full CacheEntry, this
// projects the primary on-disk path back out of it.
export function entryPath(entry: CacheEntry): string {
  return entry.kind === 'hls' ? entry.playlistPath : entry.path;
}

export function putCachedFile(s: ManagerState, forKey: string, folder: string) {
  //
  const key = CacheKeyPolicy.keyFor(forKey);
  const cacheKeyStr = CacheKeyPolicy.filePathFor(forKey, folder, KEY_PREFIX);
  const existing = s.memoryCache?.get(key);

  s.memoryCache?.put(key, toMediaEntry(cacheKeyStr, existing));
}

export function getCachedFile(
  s: ManagerState,
  forKey: string
): string | undefined {
  const key = CacheKeyPolicy.keyFor(forKey);
  const entry = s.memoryCache?.get(key);
  return entry ? entryPath(entry) : undefined;
}

// Serve-guard (issue #5 read side): only VERIFIED entries are ever served.
// Registration implies verified (UC-CacheLargeFile INV-01); on-disk files
// carrying the temp/unverified suffix are deleted, never resurrected.
// `undefined` is the documented "cache miss — play the origin URL" signal
// consumed by useAsyncCache; a dangling local path is never returned.
export async function getCachedFileAsync(
  s: ManagerState,
  url: string,
  folder: string
): Promise<string | undefined> {
  // no url → defined no-op: caller keeps its (missing) origin source
  if (!url) {
    return undefined;
  }

  if (usesCore(s)) {
    return cachedInCore(s, url);
  }

  const key = CacheKeyPolicy.keyFor(url);
  const cacheKeyStr = CacheKeyPolicy.filePathFor(url, folder, KEY_PREFIX);

  // Check memory cache first
  const cachedKey = getCachedFile(s, url);
  if (cachedKey) {
    // Verify file still exists
    if (await s.storage.existsFile(cachedKey)) {
      return cachedKey;
    } else {
      // STALE_ENTRY: registered but file gone — evict, degrade to origin
      s.memoryCache?.syncCache(key);
      return undefined;
    }
  }

  // Filesystem fallback — registry lost (e.g. app restart). Only files at
  // the FINAL cache path were verified in a previous session and may be
  // re-registered; a temp-convention path is never served.
  if (!isTempCachePath(cacheKeyStr)) {
    if (await s.storage.existsFile(cacheKeyStr)) {
      s.memoryCache?.syncCache(key, toMediaEntry(cacheKeyStr));
      getCachedFile(s, url);
      return cacheKeyStr;
    }
  }

  // UNVERIFIED_ENTRY: an orphaned temp-suffix partial (killed session) is
  // deleted so it can never be resurrected — request degrades to origin
  const orphanTempPath = isTempCachePath(cacheKeyStr)
    ? cacheKeyStr
    : tempCachePathFor(cacheKeyStr);
  if (await s.storage.existsFile(orphanTempPath)) {
    await s.storage.unlinkFile(orphanTempPath);
  }

  // remove reference if need
  s.memoryCache?.syncCache(key);

  return undefined;
}

export function openRegistry(
  s: ManagerState,
  cachePolicy: MemoryCachePolicyInterface,
  load: boolean
) {
  // TASK-004: generic swap — CacheEntry in place of a bare path string.
  s.memoryCache = new MemoryCacheProvider<CacheEntry>(cachePolicy);
  s.memoryCache.delegate = s.delegate;
  if (load) {
    loadCacheFromStorage(s);
  }
}

export function disableMemoryCache(s: ManagerState) {
  //
  saveCacheToStorage(s);
  s.memoryCache?.delegate && (s.memoryCache.delegate = undefined);
  s.memoryCache = undefined;
  s.policy = undefined;
}

// TASK-010 (UC-RemoveCacheAsset step 2): registry keys currently held —
// read via export() (no cachePolicy onAccess/onEvict side effects, unlike
// get()) so enumerating keys to cancel/bump never itself triggers eviction.
export function registryKeys(s: ManagerState): string[] {
  return (s.memoryCache?.export().lruCachedLocalFiles ?? []).map(
    ([key]) => key
  );
}

// TASK-004 (AssetRegistryRepository#load): version-gated read — an
// absent file, a parse error, AND a present-but-wrong/missing `version`
// field all resolve to an empty registry, NEVER a throw (contract Error
// Cases table). Only the last of those three (a real, parsed document
// whose version isn't the current one — including today's v1 shape, which
// has no `version` field at all) is a genuine "upgrade": it fires
// RegistryUpgraded and sweeps the now-orphaned files under the cache
// bucket root once. A missing file or corrupt JSON is just a cold start —
// nothing was ever validly persisted, so there is nothing to sweep.
export async function loadCacheFromStorage(s: ManagerState): Promise<{
  version: number;
  entries: Map<string, CacheEntry>;
}> {
  const jsonStr = await s.storage.read(localFileUrl(s), 'utf8');

  if (!jsonStr) {
    // file missing (first run) — never throws
    s.segmentTotalLengths = new Map();
    return { version: 0, entries: new Map() };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonStr);
  } catch (error) {
    // corrupt/unparsable JSON — never throws, never repaired-in-place
    s.segmentTotalLengths = new Map();
    return { version: 0, entries: new Map() };
  }

  if (!parsed || parsed.version !== REGISTRY_VERSION) {
    // v1 (untagged) or any other non-current version — discard wholesale,
    // one-time prefix-scoped orphan sweep (RH5: not a full-disk scan).
    const swept = await s.storage.sweepOrphans(cacheFolder(s));
    DeviceEventEmitter.emit(REGISTRY_UPGRADED_EVENT, {
      sweptCount: swept.swept.length,
      bytesReclaimed: swept.bytesReclaimed,
    });
    // TASK-006: an old/untagged document has no side-map section — hydrate
    // empty, exactly like the discarded entries above.
    s.segmentTotalLengths = new Map();
    return { version: 0, entries: new Map() };
  }

  // version === 2 — hydrate the in-memory registry normally.
  s.memoryCache?.load(jsonStr);
  const entries = new Map<string, CacheEntry>(
    (s.memoryCache?.export().lruCachedLocalFiles ?? []) as Array<
      [string, CacheEntry]
    >
  );
  // TASK-006: hydrate the side map from its own top-level section — a v2
  // document written before this task simply has no `segmentTotalLengths`
  // key, so this yields an empty map (side-map lookups on it are
  // `undefined`, never a throw).
  s.segmentTotalLengths = new Map(
    Object.entries(
      (parsed.segmentTotalLengths ?? {}) as SegmentTotalLengthRecord
    )
  );
  return { version: REGISTRY_VERSION, entries };
}

// TASK-004 (AssetRegistryRepository#save): the on-disk document always
// carries `version: 2` — today's `Object.assign(memoryCache, {})` wrote no
// version tag at all (the confirmed gap this closes).
export function saveCacheToStorage(s: ManagerState) {
  if (s.memoryCache) {
    //
    const memoryCache = s.memoryCache.export();
    // TASK-006: side-map section, sibling to `entries`/`lruCachedLocalFiles`
    // — additive, no REGISTRY_VERSION bump.
    const segmentTotalLengths: SegmentTotalLengthRecord = Object.fromEntries(
      s.segmentTotalLengths
    );
    const jsonObj = Object.assign(memoryCache, {
      version: REGISTRY_VERSION,
      segmentTotalLengths,
    });
    const jsonStr = JSON.stringify(jsonObj);

    return s.storage.write(localFileUrl(s), jsonStr, 'utf8');
  }

  return Promise.resolve();
}
