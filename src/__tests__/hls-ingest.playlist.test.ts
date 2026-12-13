/**
 * TASK-016 — regression suite for UC-IngestHlsPlaylist (TASK-007) and
 * UC-IngestHlsSegment (TASK-008): verified-ish write, v2 registry
 * registration under `__hls_owner`, offline fallback, always-respond.
 *
 * `addPlaylistHandler`/`addSegmentHandler` are invoked directly (same
 * private-access convention as verified-cache-writes.test.ts /
 * serve-guard.test.ts — `(manager as any)`), with a hand-rolled
 * ResponseInterface double, rather than driving the full native bridge —
 * this is what the UCs' own Test Surface calls "force every internal
 * branch via mocks".
 *
 * UNBLOCKED (round-ledger D4, r1-a2): TASK-006 (verified writeTemp/
 * verifyAndPromote, pin-generation-guard scope substrate) has landed. Both
 * handlers now write to a TEMP path first (`tempCachePathFor`) and promote
 * atomically via `CacheFileRepository.verifyAndPromote` — segments use
 * `writeTemp`'s native direct-to-disk download literally (no transform
 * needed); the playlist body still fetches in-memory (its URL-rewrite
 * transform has no writeTemp hook) but is temp-written + verified +
 * promoted the same way. Segment fetch mocks below carry an explicit
 * `Content-Length` header matching the fetched payload's own length so
 * verifyAndPromote's size check (`stat(tempPath).size === contentLength`)
 * passes under this repo's jest mock (whose `stat().size` is the raw
 * stored-string length, not a base64-decoded byte count).
 */
import { CACHE_STATUS_EVENT } from '../ProxyCacheManager';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import {
  PORT,
  PLAYLIST_URL,
  b64,
  SAMPLE_PLAYLIST,
  mockResponse,
  newReadyManager,
  playlistFilePath,
} from '../__mock__/hls-ingest-helpers';

describe('UC-IngestHlsPlaylist — Test Surface (TASK-007)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('TS-INV-01: no playlistPath registered for the key while the fetch is in flight', async () => {
    const manager = await newReadyManager('hls-ingest-inv01');
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);
    const res = mockResponse();

    let resolveFetch: (v: any) => void = () => {};
    (manager as any)._sessionTask.dataTask = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    const pending = (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      res
    );

    expect(manager.memoryCache?.has(key)).toBe(false);

    resolveFetch({
      data: b64(SAMPLE_PLAYLIST),
      respInfo: { status: 200, headers: {} },
    });
    await pending;

    expect(manager.memoryCache?.has(key)).toBe(true);
  });

  it('TS-INV-03 / offline fallback: origin unreachable + a previously cached playlist exists → 200 STALE-FALLBACK', async () => {
    const manager = await newReadyManager('hls-ingest-inv03');
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);
    const statusEvents = recordEvents(CACHE_STATUS_EVENT);

    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: { 'Content-Length': String(SAMPLE_PLAYLIST.length) },
    });
    const first = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      first
    );
    expect(first.calls[0]?.code).toBe(200);
    // the body actually written/served is the REWRITTEN playlist (segment
    // URIs rewritten to the local proxy by reverseProxyPlaylist) — the
    // fallback below must serve exactly what was cached, byte for byte.
    const cachedBody = first.calls[0]?.body;

    // origin now unreachable for a refresh of the SAME playlist
    BlobUtilMock.__setFetchError(new Error('origin unreachable'));
    const second = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      second
    );

    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]?.code).toBe(200);
    expect(second.calls[0]?.body).toBe(cachedBody);
    expect(statusEvents.events).toContainEqual({
      key,
      status: 'STALE-FALLBACK',
    });
    statusEvents.stop();
  });

  it('BUG-4 fix (r3-a2): a PREFETCH-ONLY asset (playlist file holds RAW origin text, never run through addPlaylistHandler — the exact shape PrefetchWindow.registerPrefetchedPlaylist leaves on disk) still gets a proxy-rewritten STALE-FALLBACK body, not raw origin text', async () => {
    const manager = await newReadyManager('hls-ingest-bug4-prefetch-only');
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);

    // Simulate what a prefetch-only ingest leaves behind: the RAW,
    // un-rewritten origin playlist text written straight to the FINAL path
    // (no rewrite ever applied), and an `hls` owner entry registered for it
    // — `addPlaylistHandler` is never called for this asset before the
    // fallback below, matching a real player's very FIRST request for an
    // asset that was only ever prefetched.
    BlobUtilMock.__seedFile(filePath, SAMPLE_PLAYLIST);
    (manager.memoryCache as any)?.put(key, {
      kind: 'hls',
      playlistPath: filePath,
      segmentPaths: [],
      bytes: SAMPLE_PLAYLIST.length,
      generation: 0,
      pinCount: 0,
    });

    // origin is down for this asset's first real playback request
    BlobUtilMock.__setFetchError(new Error('origin unreachable'));
    const res = mockResponse();
    await (manager as any).addPlaylistHandler(PLAYLIST_URL, filePath, {}, res);

    expect(res.calls).toHaveLength(1);
    expect(res.calls[0]?.code).toBe(200);

    const Buffer = require('buffer').Buffer;
    const decodedFallbackBody = Buffer.from(
      res.calls[0]?.body ?? '',
      'base64'
    ).toString('utf8');

    // segment lines are proxy-rewritten (127.0.0.1:<current port>, carrying
    // __hls_origin_url) — NOT the bare origin-relative `seg0.ts`/`seg1.ts`
    // lines SAMPLE_PLAYLIST itself contains.
    expect(decodedFallbackBody).toContain(`127.0.0.1:${PORT}`);
    expect(decodedFallbackBody).toContain('__hls_origin_url');
    const segmentLines = decodedFallbackBody
      .split('\n')
      .filter((line: string) => line.length > 0 && !line.startsWith('#'));
    expect(segmentLines.length).toBeGreaterThan(0);
    for (const line of segmentLines) {
      expect(line.startsWith(`http://127.0.0.1:${PORT}`)).toBe(true);
      expect(line).not.toBe('seg0.ts');
      expect(line).not.toBe('seg1.ts');
    }
  });

  it('TS-INV-04: every internal branch (success, origin failure w/ and w/o cache) always sends exactly one response', async () => {
    const manager = await newReadyManager('hls-ingest-inv04');

    // success
    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: {},
    });
    const successRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      successRes
    );
    expect(successRes.calls).toHaveLength(1);

    // origin failure, no cache for a DIFFERENT key
    const otherUrl = 'https://cdn.example.com/videos/other/index.m3u8';
    BlobUtilMock.__setFetchError(new Error('network down'));
    const noCacheRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      otherUrl,
      playlistFilePath(manager, otherUrl),
      {},
      noCacheRes
    );
    expect(noCacheRes.calls).toHaveLength(1);
    expect(noCacheRes.calls[0]?.code).toBe(502);

    // origin failure WITH a cached playlist (the first key, already verified above)
    const fallbackRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      fallbackRes
    );
    expect(fallbackRes.calls).toHaveLength(1);
    expect(fallbackRes.calls[0]?.code).toBe(200);
  });

  it('TS-ERR-ORIGIN_UNREACHABLE_NO_CACHE: origin fails, no prior cache → 502, response sent', async () => {
    const manager = await newReadyManager('hls-ingest-err-nocache');
    BlobUtilMock.__setFetchError(new Error('boom'));
    const res = mockResponse();

    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      res
    );

    expect(res.calls).toEqual([
      { method: 'send', code: 502, body: 'ORIGIN_UNREACHABLE_NO_CACHE' },
    ]);
  });

  it('TS-ERR-WRITE_FAILED: verified write of the playlist body fails → 500, response sent', async () => {
    const manager = await newReadyManager('hls-ingest-err-write');
    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: {},
    });
    BlobUtilMock.fs.writeFile.mockRejectedValueOnce(new Error('disk full'));
    const res = mockResponse();

    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      res
    );

    expect(res.calls).toEqual([
      { method: 'send', code: 500, body: 'WRITE_FAILED' },
    ]);
  });

  it('TS-REQ-originUrl-missing: empty originUrl handled via the fail-safe key — no crash, a response is still sent', async () => {
    const manager = await newReadyManager('hls-ingest-req-missing');
    BlobUtilMock.__setFetchError(new Error('n/a'));
    const res = mockResponse();

    await expect(
      (manager as any).addPlaylistHandler('', '', {}, res)
    ).resolves.not.toThrow();
    expect(res.calls).toHaveLength(1);
  });

  it('registers a CacheAsset{kind:"hls"} owner entry with playlistPath set on success (integration flow)', async () => {
    const manager = await newReadyManager('hls-ingest-registers-owner');
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);
    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: {},
    });
    const res = mockResponse();

    await (manager as any).addPlaylistHandler(PLAYLIST_URL, filePath, {}, res);

    const entry = manager.memoryCache?.get(key) as any;
    expect(entry.kind).toBe('hls');
    expect(entry.playlistPath).toBe(filePath);
    expect(entry.segmentPaths).toEqual([]);
    expect(BlobUtilMock.__hasFile(filePath)).toBe(true);
  });
});
