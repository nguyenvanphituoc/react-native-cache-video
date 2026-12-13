import type { CacheEntry } from '../../types/type';

// Narrow, structural view of CacheFileRepository (TASK-006) — declared
// locally (rather than importing the concrete class type everywhere it's
// consumed) so a test double can satisfy it with a plain object; TS classes
// with private members can only be satisfied structurally by another
// instance of that exact class, which would otherwise force every test to
// go through the real FileSystemManager/session plumbing just to type-check.
export interface VerifiedWriteRepo {
  writeTemp(
    url: string,
    key: string,
    opts?: { headers?: Record<string, string> }
  ): Promise<{
    tempPath: string;
    contentLength: number | null;
    status?: number;
    contentRange?: string;
  }>;
  verifyAndPromote(
    tempPath: string,
    contentLength: number | null,
    key: string,
    generation: number,
    originStatus?: number
  ): Promise<{ promoted: boolean; finalPath: string | null }>;
}

// BUG-3 fix (r2-a1): structural, feature-detected superset of
// `PreCacheDelegate` (src/types/type.d.ts, outside this scope's substrate —
// only IMPORTED for its `CacheEntry` type below, never edited). The CONCRETE
// delegate `CacheManager` assigns to `PreCacheProvider.delegate`
// (ProxyCacheManager.ts:207-208) already exposes a public `memoryCache`
// getter (ProxyCacheManager.ts:215-216) beyond what `PreCacheDelegate`'s own
// narrower type declares — this module reaches it the same way
// `sessionTask.isBusy()`/`markPrefetch()` are feature-detected below, so
// nothing outside this scope's substrate is ever imported or edited. Every
// member is optional: a delegate satisfying only the narrower
// `PreCacheDelegate` contract (e.g. a test double) degrades gracefully —
// `registerPrefetchedPlaylist` stops at whichever members are present.
export interface HlsRegistryAwareDelegate {
  onCachingPlaylistSource?: (forKey: string, data: any, folder: string) => void;
  // Only while the core's index owns the folder (there is no `memoryCache`
  // then): list a verified file under the video of the url, and mark that
  // video in use (or end one mark) while it is downloaded.
  registerIndexedFile?: (
    ownerUrl: string,
    path: string,
    bytes?: number
  ) => Promise<void>;
  holdIndexed?: (ownerUrl: string, inUse: boolean) => void;
  memoryCache?: {
    get(key: string): CacheEntry | undefined;
    put(key: string, value: CacheEntry): void;
  };
}

// RNCV_* DeviceEventEmitter convention (matches CACHE_ENTRY_DISCARDED_EVENT /
// CACHE_STATUS_EVENT / REGISTRY_UPGRADED_EVENT elsewhere in this codebase).
// [[domain-model#Domain-Events]] PrefetchWindowChanged.
export const PREFETCH_WINDOW_CHANGED_EVENT = 'RNCV_PREFETCH_WINDOW_CHANGED';

export type PrefetchItemStatus =
  | 'queued'
  | 'downloading'
  | 'settled'
  | 'cancelled';

export interface PrefetchItem {
  url: string;
  distance: number;
  status: PrefetchItemStatus;
}

export interface SetActiveWindowOpts {
  ahead?: number;
  behind?: number;
  /** Optional per-call override of the HLS "first N segments" count —
   *  threaded through from [[usecases/UC-UsePrefetchHook]]'s own opts shape
   *  (TASK-013, cross-scope); falls back to this instance's configured
   *  default when omitted. */
  segmentCount?: number;
}

export interface PrefetchWindowChangedPayload {
  enqueued: string[];
  cancelled: string[];
}

export interface PrefetchHlsAssetOutput {
  url: string;
  status: 'settled' | 'cancelled';
  segmentsIngested: number;
}
