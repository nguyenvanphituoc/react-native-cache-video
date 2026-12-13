/** full-lifecycle — a prefetched item plays from cache (stage 7). */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { getOriginURL } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import { __resetPinGenerationGuardForTests } from '../Libs/pinGenerationGuard';
import {
  b64,
  playlist,
  mockResponse,
  waitForResponse,
  waitFor,
  playlistFilePath,
} from '../__mock__/full-lifecycle-helpers';

// ---------------------------------------------------------------------------
// Stage 7 — a prefetched item plays from cache; the D6 registry-visibility
// gap is exercised and documented HONESTLY, not hidden.
// ---------------------------------------------------------------------------
describe('Stage 7 — a prefetched item plays from cache; the D6 registry-visibility gap (R2/R3/R9) is re-verified CLOSED by the round-2 fixes (BUG-2/BUG-3), plus a residual port-rewrite gap surfaced along the way', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('playback continuity DOES hold (no re-download) for a prefetched segment; R2/R3 byte-accounting now SEES the served segment (BUG-2 fix) and no file leaks on later removal (round-ledger D6 closed)', async () => {
    const manager = new CacheManager(
      'lifecycle-prefetch-plays-from-cache',
      true
    );
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52107);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-prefetch/index.m3u8';
    const SEG0 = 'https://cdn.example.com/videos/lifecycle-prefetch/seg0.ts';
    const SEG1 = 'https://cdn.example.com/videos/lifecycle-prefetch/seg1.ts';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const seg0Path = CacheKeyPolicy.filePathFor(
      SEG0,
      manager.cacheFolder,
      KEY_PREFIX
    );

    // playlist fetch (prefetch's own discovery pass) + both segment fetches,
    // scripted in the exact call order PrefetchWindow issues them (serial).
    BlobUtilMock.__queueFetchResponse({
      data: b64(playlist(['seg0.ts', 'seg1.ts'])),
      headers: {},
    });
    const seg0Payload = 'seg0-prefetched-bytes';
    const seg1Payload = 'seg1-prefetched-bytes';
    BlobUtilMock.__queueFetchResponse({
      data: b64(seg0Payload),
      headers: { 'Content-Length': String(b64(seg0Payload).length) },
    });
    BlobUtilMock.__queueFetchResponse({
      data: b64(seg1Payload),
      headers: { 'Content-Length': String(b64(seg1Payload).length) },
    });

    // driven ONLY through the public CacheManager.setActiveWindow surface
    manager.setActiveWindow([PLAYLIST_URL], 0, {
      ahead: 0,
      behind: 0,
      segmentCount: 2,
    });
    await waitFor(() => BlobUtilMock.__hasFile(seg0Path));

    // D7 is live end-to-end: real files landed via the forwarder → real
    // PrefetchWindow → real CacheFileRepository — nothing here was mocked.
    expect(BlobUtilMock.__hasFile(seg0Path)).toBe(true);

    // D6, part 1 (registry visibility — CLOSED, BUG-3 fix): the prefetch's
    // OWN playlist fetch now registers a real `kind:'hls'` owner via
    // PrefetchWindow.registerPrefetchedPlaylist (the PreCacheDelegate seam),
    // the moment the playlist text is fetched+verified+promoted — before
    // any segment is ever ingested.
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);
    const ownerAfterPrefetch = manager.memoryCache?.get(ownerKey) as any;
    expect(ownerAfterPrefetch.kind).toBe('hls');
    expect(typeof ownerAfterPrefetch.playlistPath).toBe('string');
    // TASK-010 (UC-PrefetchSegmentRegistration INV-01/INV-02): FLIPPED from
    // the pre-BUG-10-fix `toEqual([])` — a segment already written to disk
    // by the prefetch engine (seg0Path exists, per the waitFor above) is
    // now reachable from the owner's segmentPaths BEFORE playback ever
    // starts, not only after a request is served through addSegmentHandler.
    expect(ownerAfterPrefetch.segmentPaths.length).toBeGreaterThan(0);
    expect(ownerAfterPrefetch.segmentPaths).toContain(seg0Path);
    expect(ownerAfterPrefetch.bytes).toBeGreaterThan(0);

    // Now simulate PLAYBACK actually starting: the playlist is ingested for
    // real (a fresh origin fetch — it was never disk-cached by the prefetch).
    BlobUtilMock.__setFetchResponse({
      data: b64(playlist(['seg0.ts', 'seg1.ts'])),
      headers: {},
    });
    const playRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      playRes
    );
    const ownerAfterPlaylistOnly = manager.memoryCache?.get(ownerKey) as any;
    // TASK-010 flip (same INV-02 premise as above): registerHlsOwner's
    // re-ingest branch (ProxyCacheManager.ts) only refreshes `playlistPath`
    // on an existing `hls` owner — it leaves `segmentPaths` untouched — so
    // the segment the prefetch already registered survives this playlist
    // re-fetch; it does NOT reset to empty.
    expect(ownerAfterPlaylistOnly.segmentPaths).toContain(seg0Path);
    const bytesAfterPlaylistOnly = ownerAfterPlaylistOnly.bytes;

    // The player now requests the already-prefetched segment.
    const fetchCallsBefore = (BlobUtilMock.config as jest.Mock).mock.calls
      .length;
    const segRes = mockResponse();
    await (manager as any).addSegmentHandler(SEG0, seg0Path, {}, segRes);
    await waitForResponse(segRes);

    // PASS — playback continuity DOES hold: served straight from the
    // prefetched file, no re-download (no new BlobUtilMock.config() calls).
    expect(segRes.calls[0]?.code).toBe(200);
    expect((BlobUtilMock.config as jest.Mock).mock.calls.length).toBe(
      fetchCallsBefore
    );

    // D6, part 2 (R2/R3 byte-accounting blind spot — CLOSED, BUG-2 fix):
    // addSegmentHandler's disk-first branch registers the served file under
    // its owner when one exists (ProxyCacheManager.ts, addSegmentHandler
    // disk-hit branch). TASK-010 update: with BUG-10 fixed, this segment was
    // ALREADY registered by the prefetch itself (see ownerAfterPrefetch
    // above) — registerSegmentUnderOwner's `includes` guard makes this serve
    // an idempotent no-op (segmentPaths/bytes unchanged), not a first-ever
    // registration; the byte-accounting gap this closes now shows up only
    // for a segment the prefetch never reached (the disk-hit branch is still
    // live for that case, just not exercised by this already-prefetched
    // segment).
    const ownerAfterServe = manager.memoryCache?.get(ownerKey) as any;
    // The window was warmed with segmentCount: 2, so the prefetch registered
    // BOTH seg0 and seg1 before playback — idempotency is "the serve changed
    // nothing", not "exactly one path is listed". Asserting a hard-coded
    // single-element array here contradicted this stage's own setup.
    const seg1Path = CacheKeyPolicy.filePathFor(
      SEG1,
      manager.cacheFolder,
      KEY_PREFIX
    );
    expect(ownerAfterServe.segmentPaths).toEqual(
      ownerAfterPlaylistOnly.segmentPaths
    );
    expect(ownerAfterServe.segmentPaths).toEqual([seg0Path, seg1Path]);
    expect(new Set(ownerAfterServe.segmentPaths).size).toBe(
      ownerAfterServe.segmentPaths.length
    ); // no duplicate from the serve
    expect(ownerAfterServe.bytes).toBe(bytesAfterPlaylistOnly); // already accounted by the prefetch — idempotent

    // D6, part 3 (R2/R3 consequence — CLOSED, BUG-2 fix): the owner's
    // registry entry now DOES account for this segment, so removing the
    // owner cleans it up like any other tracked segment — no leak.
    await manager.removeCachedVideo(PLAYLIST_URL);
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);
    expect(BlobUtilMock.__hasFile(seg0Path)).toBe(false); // NOT leaked — R2/R3 holds
  }, 15000);

  it('R9 FIXED — CONFIRMED: an origin-down FIRST playlist request for a prefetch-ONLY asset now gets the 200 STALE-FALLBACK an already-played asset gets (BUG-3 fix); BUG-4 fix CONFIRMED — the served body is proxy-rewritten with the CURRENT running port at serve time, not raw origin text', async () => {
    const PORT = 52108;
    const manager = new CacheManager('lifecycle-prefetch-r9-blind', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(PORT);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-prefetch-r9/index.m3u8';
    const SEG0 = 'https://cdn.example.com/videos/lifecycle-prefetch-r9/seg0.ts';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const seg0Path = CacheKeyPolicy.filePathFor(
      SEG0,
      manager.cacheFolder,
      KEY_PREFIX
    );

    BlobUtilMock.__queueFetchResponse({
      data: b64(playlist(['seg0.ts'])),
      headers: {},
    });
    const seg0Payload = 'seg0-bytes';
    BlobUtilMock.__queueFetchResponse({
      data: b64(seg0Payload),
      headers: { 'Content-Length': String(b64(seg0Payload).length) },
    });

    manager.setActiveWindow([PLAYLIST_URL], 0, {
      ahead: 0,
      behind: 0,
      segmentCount: 1,
    });
    await waitFor(() => BlobUtilMock.__hasFile(seg0Path));
    // D6 CLOSED (BUG-3 fix): the prefetch's own playlist fetch registered a
    // real `kind:'hls'` owner via PrefetchWindow.registerPrefetchedPlaylist.
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);
    const ownerAfterPrefetch = manager.memoryCache?.get(ownerKey) as any;
    expect(ownerAfterPrefetch.kind).toBe('hls');
    expect(typeof ownerAfterPrefetch.playlistPath).toBe('string');

    // now the player tries to play it for the FIRST time — origin is down
    BlobUtilMock.__setFetchError(new Error('origin unreachable'));
    const res = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      res
    );

    // R9 FIXED for a prefetch-only asset: the registered owner IS found by
    // respondWithCachedPlaylistOrError, so this now gets the SAME 200
    // STALE-FALLBACK Stage 5's already-played asset gets, not a 502.
    expect(res.calls).toHaveLength(1);
    // sendRaw, not send: the stale-fallback body comes from
    // reverseProxyPlaylist, which returns BASE64. Routing it through `send`
    // would encode it a second time and hand the player base64 text.
    expect(res.calls[0]?.method).toBe('sendRaw');
    expect(res.calls[0]?.code).toBe(200);

    // BUG-4 FIXED — CONFIRMED (r3-a2): the file on disk for a prefetch-only
    // asset holds the RAW origin text (registerPrefetchedPlaylist's
    // already-established convention), but `respondWithCachedPlaylistOrError`
    // now rewrites it with `reverseProxyPlaylist` at SERVE time, using the
    // CURRENT running port — the exact same transform a fresh ingest via
    // `addPlaylistHandler` applies (see Stage 5's cachedBody). The served
    // body must therefore be indistinguishable from a fresh rewrite: every
    // segment line points at this proxy (`127.0.0.1:<PORT>`) carrying
    // `__hls_origin_url`, never a bare origin-relative segment name.
    const Buffer = require('buffer').Buffer;
    const decodedFallbackBody = Buffer.from(
      res.calls[0]?.body ?? '',
      'base64'
    ).toString('utf8');
    const rawOriginText = playlist(['seg0.ts']);
    expect(decodedFallbackBody).not.toBe(rawOriginText); // no longer raw, un-rewritten origin text
    expect(decodedFallbackBody).toContain(`127.0.0.1:${PORT}`);
    expect(decodedFallbackBody).toContain('__hls_origin_url');

    const segmentLines = decodedFallbackBody
      .split('\n')
      .filter((line: string) => line.length > 0 && !line.startsWith('#'));
    expect(segmentLines.length).toBeGreaterThan(0);
    for (const line of segmentLines) {
      // proxy-rewritten, not the bare origin-relative `seg0.ts` line
      // `playlist(['seg0.ts'])` itself contains.
      expect(line).not.toBe('seg0.ts');
      expect(line.startsWith(`http://127.0.0.1:${PORT}`)).toBe(true);

      // strong round-trip: decoding the rewritten URI through the SAME
      // `getOriginURL` the real proxy dispatch path uses (ProxyCacheManager
      // addRequestHandlers, Utils/util.ts) must recover the ORIGINAL origin
      // segment URL exactly — proving this is a real, resolvable proxy
      // rewrite, not just a string that happens to contain "127.0.0.1".
      const parsed = new URL(line);
      const reqPath = `${parsed.pathname}${parsed.search}`;
      expect(getOriginURL(reqPath, PORT)).toBe(SEG0);
    }
  }, 15000);
});
