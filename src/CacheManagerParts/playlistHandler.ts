import type { ResponseInterface } from '../types/type';
import { HLS_CONTENT_TYPE } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { reverseProxyPlaylist } from '../Utils/util';
import { tempCachePathFor } from '../Libs/fileSystem';
import { getGeneration, setDownloading } from '../Libs/pinGenerationGuard';
import { isSuccessStatus } from '../Libs/verifiedWrite';
import {
  byteLengthOfBase64,
  emitCacheStatus,
  registerHlsOwner,
} from './hlsRegistry';
import { contentTypeOf } from './originHelpers';
import { runningPort, type ManagerState } from './state';

// R9 offline fallback: serves the last verified playlist body for `key`
// when the origin gave no usable playlist; otherwise `originStatus` when the
// origin answered with a non-2xx one, else 502 ORIGIN_UNREACHABLE_NO_CACHE.
// Always terminates the request (R10) — this is itself one of the
// always-respond branches, never throws past this point.
//
// BUG-4 fix (r3-a2, DW-7/R9): the file on disk holds the RAW, un-rewritten
// origin playlist text — by design, port-independent, since the bridge
// server's port is ephemeral per session (BUG-1, r1-a2 port-range fix) and
// `PrefetchWindow.registerPrefetchedPlaylist` writes to this IDENTICAL final
// path (`CacheKeyPolicy.filePathFor`) in that same raw form.
// `addPlaylistHandler` below stores the same raw form for a played asset too,
// so this is the ONE shared serve path for both cases: rewrite segment URIs to
// the CURRENT running port via `reverseProxyPlaylist` — the exact transform
// `addPlaylistHandler` runs on a fresh origin fetch — before ever sending
// a cached-fallback body. Byte-equivalent to a fresh rewritten playlist
// (same raw text + same port -> same output).
async function respondWithCachedPlaylistOrError(
  s: ManagerState,
  key: string,
  forUrl: string,
  reverseRes: ResponseInterface,
  originStatus?: number
): Promise<void> {
  const entry = s.memoryCache?.get(key);

  if (entry && entry.kind === 'hls' && entry.playlistPath) {
    const exists = await s.storage.existsFile(entry.playlistPath);
    if (exists) {
      const rawText = await s.storage.read(entry.playlistPath, 'utf8');
      const Buffer = require('buffer').Buffer;
      const rawBase64 = Buffer.from(rawText, 'utf8').toString('base64');
      const port = runningPort(s)!;
      const cachedBody = reverseProxyPlaylist(rawBase64, forUrl, port);
      s.lastHlsOwnerKey = key;
      emitCacheStatus(key, 'STALE-FALLBACK');
      reverseRes.sendRaw(200, HLS_CONTENT_TYPE, cachedBody);
      return;
    }
  }

  emitCacheStatus(key, 'MISS');
  if (originStatus !== undefined) {
    reverseRes.send(originStatus, 'text/plain', 'ORIGIN_ERROR');
    return;
  }
  reverseRes.send(502, 'text/plain', 'ORIGIN_UNREACHABLE_NO_CACHE');
}

// TASK-007 (UC-IngestHlsPlaylist): fetch → verified write (temp → verify →
// atomic promote) → v2 registration → respond, OR offline fallback, OR a
// mapped error — every path ends in reverseRes.send/json/html (R10;
// closes the confirmed bare `throw error` gap with no response ever
// sent).
//
// CacheFileRepository.verifyAndPromote (TASK-006) closes the
// temp-then-atomic-promote gap. `writeTemp` itself is NOT used here — it
// downloads origin bytes STRAIGHT to disk with no transform hook, and the
// fetch stays in-memory (unchanged) so only the temp-write is new. The temp
// file is written as plain utf8 text so `contentLength` — a self-computed
// value, not the origin's Content-Length (which would describe a
// differently-encoded body) — matches `stat(tempPath).size` exactly on a real
// device (utf8 byte count of ASCII m3u8 text) AND under this repo's jest mock
// (which measures stored-string length). `verifyAndPromote` still closes the
// no-resurrection guard (R4) via the generation captured before the fetch
// started.
//
// BUG-4 fix (r3-a2, DW-7/R9): the persisted body is the RAW origin
// playlist text, NOT the proxy-rewritten form — segment URIs are only
// rewritten (`reverseProxyPlaylist`) transiently, for THIS response
// (`playlistStr` below) and again at serve time for any later
// cached-fallback serve (`respondWithCachedPlaylistOrError`). Storing raw
// text keeps the cached file port-independent (the bridge server's port is
// ephemeral per session) and matches
// `PrefetchWindow.registerPrefetchedPlaylist`'s already-established raw
// convention at the identical final path — one format on disk, one shared
// rewrite-at-serve-time path, for both a played and a prefetch-only asset.
export async function addPlaylistHandler(
  s: ManagerState,
  forUrl: string,
  filePath: string,
  headers: any,
  reverseRes: ResponseInterface
) {
  const key = CacheKeyPolicy.keyFor(forUrl);
  // TASK-005: generation captured BEFORE the fetch starts — a promote that
  // lands after a concurrent evict/remove bumped `key`'s generation is
  // rejected by verifyAndPromote's checkPromote guard (no-resurrection).
  const generation = getGeneration(key);
  // Marked until this request settles: evicting `key` now would bump its
  // generation and discard the body being fetched.
  setDownloading(key, true);

  try {
    let fetchResult;
    try {
      fetchResult = await s.sessionTask.dataTask(forUrl, { headers });
    } catch (fetchError) {
      // origin fetch threw (network/timeout) — same as an explicit `error`
      return await respondWithCachedPlaylistOrError(s, key, forUrl, reverseRes);
    }

    const { data, error, ...response } = fetchResult;
    if (error) {
      return await respondWithCachedPlaylistOrError(s, key, forUrl, reverseRes);
    }

    // dataTask resolves for any HTTP status. A non-2xx body is an error
    // page, not a playlist: it is never written, so a good cached copy
    // stays as it was (UC-OriginErrorRejection INV-01).
    const originStatus = response.respInfo?.status ?? 200;
    if (!isSuccessStatus(originStatus)) {
      return await respondWithCachedPlaylistOrError(
        s,
        key,
        forUrl,
        reverseRes,
        originStatus
      );
    }

    const port = runningPort(s)!;
    const playlistStr = reverseProxyPlaylist(data, forUrl, port);
    const Buffer = require('buffer').Buffer;
    // BUG-4 fix (r3-a2): store the RAW origin text on disk, not the
    // rewritten form — `data` is the origin's own base64 body, decoded
    // verbatim. Port-independent by design (matches
    // `PrefetchWindow.registerPrefetchedPlaylist`'s already-established
    // raw-text convention at this SAME final path); the rewrite for THIS
    // response still happens above (`playlistStr`), and the rewrite for
    // any future cached-fallback serve happens at serve time in
    // `respondWithCachedPlaylistOrError`.
    const originText = Buffer.from(data, 'base64').toString('utf8');
    const contentLength = byteLengthOfBase64(data);
    const tempPath = tempCachePathFor(filePath);

    let finalPath: string | null;
    try {
      await s.storage.write(tempPath, originText, 'utf8');
      const promoteResult = await s.cacheFileRepo.verifyAndPromote(
        tempPath,
        contentLength,
        key,
        generation
      );
      finalPath = promoteResult.finalPath;
    } catch (writeError) {
      return reverseRes.send(500, 'text/plain', 'WRITE_FAILED');
    }

    if (finalPath === null) {
      // AssetDiscarded (size mismatch / stale generation) — DO NOT
      // register, fall through to the offline-fallback check (UC step
      // 4d/5): a previously cached playlist if one exists, else a mapped
      // error. Never a silent 200 with an unverified body.
      return await respondWithCachedPlaylistOrError(s, key, forUrl, reverseRes);
    }

    s.lastHlsOwnerKey = key;
    registerHlsOwner(s, key, finalPath, contentLength);
    emitCacheStatus(key, 'MISS');

    return reverseRes.sendRaw(
      originStatus,
      contentTypeOf(response.respInfo?.headers, HLS_CONTENT_TYPE),
      playlistStr
    );
  } catch (unexpectedError) {
    // R10: ANY other internal error still ends in a response — falls back
    // to a previously cached playlist when one exists, else a mapped error.
    if (reverseRes.closed !== true) {
      try {
        await respondWithCachedPlaylistOrError(s, key, forUrl, reverseRes);
      } catch (_fallbackError) {
        // last-resort guard: the fallback itself failed before sending —
        // still never leave the request hanging.
        reverseRes.send(500, 'text/plain', 'WRITE_FAILED');
      }
    }
  } finally {
    setDownloading(key, false);
  }
}
