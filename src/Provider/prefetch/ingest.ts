import type { SessionTaskInterface } from '../../types/type';
import type { PrefetchAwareSessionTask } from '../../Libs/session';
import {
  FileBucket,
  tempCachePathFor,
  type FileSystemManager,
} from '../../Libs/fileSystem';
import {
  isSuccessStatus,
  OriginStatusRejectedError,
} from '../../Libs/verifiedWrite';
import { getGeneration, setDownloading } from '../../Libs/pinGenerationGuard';
import * as CacheKeyPolicy from '../../Utils/cacheKeyPolicy';
import { KEY_PREFIX } from '../../Utils/constants';
import {
  isMasterPlaylist,
  selectVariant,
  segmentsOf,
  type Segment,
} from './playlistParsing';
import type { HlsRegistryAwareDelegate, VerifiedWriteRepo } from './types';

/** What the ingest functions need from the window that owns them. */
export interface IngestContext {
  sessionTask: SessionTaskInterface;
  storage: FileSystemManager;
  cacheFileRepo: VerifiedWriteRepo;
  getDelegate?: () => HlsRegistryAwareDelegate | undefined;
}

export function markPrefetch(
  sessionTask: SessionTaskInterface,
  url: string,
  active: boolean
): void {
  const ext = sessionTask as Partial<PrefetchAwareSessionTask>;
  ext.markPrefetch?.(url, active);
}

// Fetch the playlist body (tagged as a prefetch fetch — never counted by
// isBusy()) and resolve its segment and map URIs to absolute URLs via the
// SAME `absoluteURL` helper `processPlaylistLine` uses for the proxy's own
// playlist rewrite (Utils/util.ts) — lines starting with '#' are tags,
// everything else is a segment URI (relative or absolute). Also returns
// the decoded raw text (BUG-3 fix, r2-a1) so `registerPrefetchedPlaylist`
// can persist it without re-fetching.
export async function fetchPlaylist(
  ctx: IngestContext,
  playlistUrl: string,
  // BUG-12 fix: guards the ONE level of descent below. A master playlist
  // may only point at media playlists (RFC 8216 §4.3.4.2 — variants are
  // never themselves masters), so one level is the complete case; the flag
  // makes a malformed/self-referential ladder terminate instead of looping.
  allowVariantDescent: boolean = true
): Promise<{ text: string; segments: Segment[] }> {
  markPrefetch(ctx.sessionTask, playlistUrl, true);
  let response;
  try {
    response = await ctx.sessionTask.dataTask(playlistUrl, {});
  } finally {
    markPrefetch(ctx.sessionTask, playlistUrl, false);
  }

  // An error page must be neither cached nor read as a list of segments.
  const status = response?.respInfo?.status ?? 200;
  if (!isSuccessStatus(status)) {
    throw new OriginStatusRejectedError(status);
  }

  const Buffer = require('buffer').Buffer;
  const text = Buffer.from(response?.data ?? '', 'base64').toString('utf8');

  // BUG-12 (UC-SlidingWindowSegmentDelivery, hypothesis (a) — CONFIRMED
  // against https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8): a MASTER
  // playlist's non-tag lines are variant playlist URIs, not media segments.
  // Treating them as segments (the pre-fix behavior) "warms" five tiny
  // .m3u8 files and lands no media at all — exactly the 2026-07-26 smoke
  // symptom. Descend one level into the variant and take ITS segments.
  if (allowVariantDescent && isMasterPlaylist(text)) {
    const variantUrl = selectVariant(text, playlistUrl);
    if (variantUrl) {
      const variant = await fetchPlaylist(ctx, variantUrl, false);
      // Return the MASTER's text (it is what this url caches/serves as the
      // playlist body) with the VARIANT's real media segments.
      return { text, segments: variant.segments };
    }
  }

  return { text, segments: segmentsOf(text, playlistUrl) };
}

// BUG-3 fix (r2-a1, round-ledger D6): the prescribed fix route — invoke
// the EXISTING `PreCacheDelegate` seam (`onCachingPlaylistSource`, already
// wired to `PreCacheProvider.delegate`) so a prefetched playlist is
// "registered the same way a played one is" (fix_hint, EVAL BUG-3), no
// substrate widening (ProxyCacheManager.ts is neither imported nor
// edited). Writes the playlist body through the SAME verified-write
// primitive (temp write -> verifyAndPromote, TASK-006) as
// `addPlaylistHandler`, at the IDENTICAL final path
// `CacheKeyPolicy.filePathFor` derives — the exact disk path the offline
// fallback (`respondWithCachedPlaylistOrError`) reads from.
//
// `onCachingPlaylistSource` alone only ever produces a `kind: 'media'`
// `CacheEntry` (`PreCacheDelegate`'s own generic-media contract) — the
// offline-fallback branch specifically requires `kind: 'hls'` +
// `playlistPath` (the shape `registerHlsOwner` produces for a real ingest).
// Closing that gap means reaching the SAME public `memoryCache` getter
// `registerHlsOwner` itself writes through (already used directly by this
// repo's own integration tests) and replicating its exact upsert shape —
// feature-detected via `HlsRegistryAwareDelegate`, so a delegate exposing
// only the narrower `PreCacheDelegate` contract still gets the generic
// (media-kind) registration and simply skips the rest.
export async function registerPrefetchedPlaylist(
  ctx: IngestContext,
  url: string,
  rawText: string
): Promise<void> {
  const delegate = ctx.getDelegate?.();
  if (!delegate) {
    return;
  }

  try {
    const folder = ctx.storage.getBucketFolder(FileBucket.cache);
    const key = CacheKeyPolicy.keyFor(url);
    const finalPath = CacheKeyPolicy.filePathFor(url, folder, KEY_PREFIX);
    const tempPath = tempCachePathFor(finalPath);
    // TASK-005: generation captured BEFORE the write starts — a concurrent
    // remove/evict of this same owner key bumps it, so a promote that
    // lands after is correctly discarded (R4, no-resurrection guard),
    // exactly like `addPlaylistHandler`'s own generation capture.
    const generation = getGeneration(key);
    const Buffer = require('buffer').Buffer;
    const contentLength = Buffer.byteLength(rawText, 'utf8');

    await ctx.storage.write(tempPath, rawText, 'utf8');
    // verifyAndPromote returns {promoted, finalPath} since TASK-002 widened
    // it for the origin-status gate (BUG-11); collapse it back to the
    // path-or-null this call site has always branched on.
    const promoteResult = await ctx.cacheFileRepo.verifyAndPromote(
      tempPath,
      contentLength,
      key,
      generation
    );
    const promoted = promoteResult.promoted ? promoteResult.finalPath : null;
    if (promoted === null) {
      // AssetDiscarded (size mismatch / stale generation) — never
      // register a write that didn't verify/promote.
      return;
    }

    // Generic registration (PreCacheDelegate's documented contract) —
    // `data: null` mirrors `prepareSourceMedia`'s own "already written to
    // disk, just register" call (PreCacheProvider.ts) since the body was
    // just promoted above, not passed through here.
    delegate.onCachingPlaylistSource?.(url, null, folder);

    // HLS-shaped registration ("the same way a played one is") —
    // replicates `registerHlsOwner`'s exact upsert: refresh `playlistPath`
    // on an existing `hls` entry (never touching its accumulated
    // `segmentPaths`/`bytes`/`generation`/`pinCount`), else create a fresh
    // one.
    const registry = delegate.memoryCache;
    if (registry?.get && registry?.put) {
      const existing = registry.get(key);
      if (existing && existing.kind === 'hls') {
        registry.put(key, { ...existing, playlistPath: promoted });
      } else {
        registry.put(key, {
          kind: 'hls',
          playlistPath: promoted,
          segmentPaths: [],
          bytes: contentLength,
          generation: 0,
          pinCount: 0,
        });
      }
    }
  } catch (error) {
    // Best-effort: a registration failure never blocks this caller's
    // segment ingestion (matches ingestSegment's own swallow-and-continue
    // style below).
  }
}

// TASK-006 (BUG-10 fix, UC-PrefetchSegmentRegistration): appends
// `segmentPath` to the owner's `segmentPaths`/`bytes` via the SAME
// `HlsRegistryAwareDelegate.memoryCache` seam `registerPrefetchedPlaylist`
// above already uses — no new seam (mirrors the manager's
// `registerSegmentUnderOwner` shape, but reached only through the delegate
// reference this window already holds). Deterministic no-op (never throws)
// when the owner isn't registered yet (no delegate, no memoryCache, or no
// prior `hls` entry under `ownerKey` — e.g. the playlist's own registration
// above was itself discarded) — a segment is never dropped SILENTLY in the
// sense of crashing or corrupting state; it simply isn't registered until an
// owner exists, exactly like `registerPrefetchedPlaylist`'s own
// missing-delegate branch.
function registerSegmentUnderOwner(
  ctx: IngestContext,
  ownerKey: string,
  segmentPath: string,
  bytes: number
): void {
  const registry = ctx.getDelegate?.()?.memoryCache;
  if (!registry?.get || !registry?.put) {
    return;
  }

  const owner = registry.get(ownerKey);
  if (!owner || owner.kind !== 'hls') {
    return;
  }
  if (owner.segmentPaths.includes(segmentPath)) {
    // idempotent — a repeat registration of the same path never
    // double-counts bytes.
    return;
  }

  registry.put(ownerKey, {
    ...owner,
    segmentPaths: [...owner.segmentPaths, segmentPath],
    bytes: owner.bytes + bytes,
  });
}

// Verified-write a single segment (TASK-006 writeTemp/verifyAndPromote —
// the SAME primitive TASK-007/008's handlers use) to the IDENTICAL final
// path `CacheKeyPolicy.filePathFor` derives for it, so a later real
// segment request through `addSegmentHandler`'s disk-first branch is
// served as a cache hit with no re-download.
export async function ingestSegment(
  ctx: IngestContext,
  url: string,
  ownerKey: string,
  // the playlist url of the video: the owner of the file in the core's index
  ownerUrl?: string
): Promise<boolean> {
  const key = CacheKeyPolicy.keyFor(url);
  const generation = getGeneration(key);
  const delegate = ctx.getDelegate?.();
  markPrefetch(ctx.sessionTask, url, true);
  // the owner is marked too, so it is not evicted before it lists the segment
  setDownloading(ownerKey, true);
  // and with the core's index owning the folder, the index is told so
  if (ownerUrl !== undefined) {
    delegate?.holdIndexed?.(ownerUrl, true);
  }
  try {
    const { tempPath, contentLength, status } =
      await ctx.cacheFileRepo.writeTemp(url, key);
    const promoteResult = await ctx.cacheFileRepo.verifyAndPromote(
      tempPath,
      contentLength,
      key,
      generation,
      status
    );
    const promoted = promoteResult.promoted ? promoteResult.finalPath : null;
    // TASK-006 (BUG-10 fix): register under the owner ONLY after a
    // successful disk write (`promoted !== null` — verifyAndPromote
    // already returned null for a discard: no Content-Length / size
    // mismatch / stale generation, same gate `registerPrefetchedPlaylist`
    // uses above). `contentLength` is guaranteed non-null here (that's one
    // of the discard conditions), so it's a safe boundary value (0, 1, or
    // arbitrarily large — plain number addition, no bitwise/Int32 path).
    if (promoted !== null) {
      registerSegmentUnderOwner(ctx, ownerKey, promoted, contentLength ?? 0);
      if (ownerUrl !== undefined) {
        // called before the release below, which the core takes in order
        delegate?.registerIndexedFile?.(
          ownerUrl,
          promoted,
          contentLength ?? undefined
        );
      }
    }
    return true;
  } catch (error) {
    // network error/cancellation (e.g. session.cancelTask fired while this
    // segment was in flight) — stop cleanly, never throw past this point.
    return false;
  } finally {
    if (ownerUrl !== undefined) {
      delegate?.holdIndexed?.(ownerUrl, false);
    }
    setDownloading(ownerKey, false);
    markPrefetch(ctx.sessionTask, url, false);
  }
}

// Fallback media ingestor (UC-PrefetchHlsAsset step 4) for callers that
// construct PrefetchWindow standalone (no PreCacheProvider wiring its own
// `prepareSourceMedia`) — same verified-write primitive as ingestSegment.
export async function ingestMediaDefault(
  ctx: IngestContext,
  url: string
): Promise<string> {
  const key = CacheKeyPolicy.keyFor(url);
  const generation = getGeneration(key);
  markPrefetch(ctx.sessionTask, url, true);
  try {
    const { tempPath, contentLength, status } =
      await ctx.cacheFileRepo.writeTemp(url, key);
    await ctx.cacheFileRepo.verifyAndPromote(
      tempPath,
      contentLength,
      key,
      generation,
      status
    );
    return url;
  } finally {
    markPrefetch(ctx.sessionTask, url, false);
  }
}
