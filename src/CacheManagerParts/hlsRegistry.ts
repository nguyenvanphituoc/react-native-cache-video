import { DeviceEventEmitter } from 'react-native';
import type { CacheEntry } from '../types/type';
import type { ManagerState } from './state';

// Diagnostic, non-authoritative signal for UC-IngestHlsPlaylist's HIT/MISS/
// STALE-FALLBACK outcome (proxy-request-gateway.contract's `X-Cache` field).
// ResponseInterface.send(code, type, body) (src/types/type.d.ts) and the
// native respond bridge (src/Libs/httpProxy.ts) carry no headers dict — this
// event is the test/diagnostics-only substitute (contract explicitly scopes
// X-Cache as "test/diagnostics only", never player-consumed).
export const CACHE_STATUS_EVENT = 'RNCV_CACHE_STATUS';
export type CacheStatus = 'HIT' | 'MISS' | 'STALE-FALLBACK';

// TASK-007 helpers (UC-IngestHlsPlaylist)
export function emitCacheStatus(key: string, status: CacheStatus) {
  DeviceEventEmitter.emit(CACHE_STATUS_EVENT, { key, status });
}

export function byteLengthOfBase64(base64Str: string): number {
  // matches util.ts#reverseProxyPlaylist's own inline `require('buffer')`
  // convention (avoids a top-level Buffer polyfill-timing dependency).
  const Buffer = require('buffer').Buffer;
  return Buffer.byteLength(base64Str, 'base64');
}

// Creates (or refreshes) the `hls` owner entry `addSegmentHandler` appends
// to. `segmentPaths` starts empty and is left untouched on a re-ingest
// (live playlists are polled repeatedly — re-adding the playlist's own
// byte count on every poll would inflate `bytes` without bound), only
// `playlistPath` is refreshed.
export function registerHlsOwner(
  s: ManagerState,
  key: string,
  playlistPath: string,
  playlistBytes: number
): void {
  const existing = s.memoryCache?.get(key);
  if (existing && existing.kind === 'hls') {
    s.memoryCache?.put(key, { ...existing, playlistPath });
    return;
  }

  const entry: CacheEntry = {
    kind: 'hls',
    playlistPath,
    segmentPaths: [],
    bytes: playlistBytes,
    generation: 0,
    pinCount: 0,
  };
  s.memoryCache?.put(key, entry);
}

// TASK-007 (UC-RangedCacheHitContentRange step 3b): one lookup, both
// kinds — `undefined` for a missing owner (including no ownerKey at all,
// TS-INV-04/R3), `CacheEntry.totalLength` for `kind: 'media'`, or the
// per-segment side map keyed by `absFilePath` for `kind: 'hls'`.
export function resolveRecordedTotal(
  s: ManagerState,
  ownerKey: string | undefined,
  absFilePath: string
): number | undefined {
  if (!ownerKey) {
    return undefined;
  }
  const owner = s.memoryCache?.get(ownerKey);
  if (!owner) {
    return undefined;
  }
  return owner.kind === 'media'
    ? owner.totalLength
    : s.segmentTotalLengths.get(absFilePath);
}

// Appends `segmentPath` to the owner's segmentPaths and accumulates its
// bytes — skipped (no double count) if this exact path is already
// registered under the owner (boundary AC).
export function registerSegmentUnderOwner(
  s: ManagerState,
  ownerKey: string,
  segmentPath: string,
  bytes: number
): void {
  const owner = s.memoryCache?.get(ownerKey);
  if (!owner || owner.kind !== 'hls') {
    return;
  }
  if (owner.segmentPaths.includes(segmentPath)) {
    return;
  }

  const updated: CacheEntry = {
    ...owner,
    segmentPaths: [...owner.segmentPaths, segmentPath],
    bytes: owner.bytes + bytes,
  };
  s.memoryCache?.put(ownerKey, updated);
}
