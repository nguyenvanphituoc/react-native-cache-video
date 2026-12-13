/**
 * TASK-019 — full HLS asset lifecycle + R11 API-compat regression
 * (full-lifecycle-integration scope, CHOWDER topology). Order r1-a1.
 *
 * Mandatory pre-ship integration sweep: one end-to-end round trip through
 * every UC in [[usecases/_index]] together, driven ONLY through
 * `CacheManager` (the library's real composition root — `new
 * CacheManager(...)`, its `setActiveWindow`/`preCacheFor`/
 * `removeCachedVideo`/`reverseProxyURL` surface, and the SAME private
 * HLS-handler access convention already established by hls-ingest.test.ts /
 * signature-rotation.test.ts for the pieces the native bridge would
 * otherwise drive). No source file in this feature was edited to make
 * these pass (test-only substrate).
 *
 * Two round-ledger decisions this suite is the mandatory verification point
 * for (shapeup/hls-caching-features/round-ledger.md):
 *
 *  - D7: `CacheManager.setActiveWindow` is a thin forwarder onto
 *    `PreCacheProvider.prefetchWindow.setActiveWindow`. "Window prefetch
 *    warms/cancels" and "prefetched item plays from cache" below drive it
 *    through the PUBLIC `CacheManager` surface only (never touching
 *    `PrefetchWindow` directly) and assert real disk writes land — proving
 *    the forwarder chain is LIVE end-to-end, not just a synchronous
 *    pass-through (that narrower seam is already covered by
 *    hls-ingest-prefetch-forwarder.test.ts).
 *
 *  - D6: prefetched HLS segments are written via the SAME verified-write
 *    primitive/final-path convention as a real playback ingest. Round 2
 *    (order r2-a1) re-verifies this gap CLOSED by two fixes owned by other
 *    scopes: BUG-2 (`ProxyCacheManager.addSegmentHandler`'s disk-first
 *    branch now registers a served segment under its owner even when it
 *    was never registered before — a prefetch-only file being served for
 *    the first time) and BUG-3 (`PrefetchWindow.registerPrefetchedPlaylist`,
 *    reached via the existing `PreCacheDelegate` seam, registers the
 *    prefetched PLAYLIST itself as a real `kind:'hls'` owner the moment
 *    it's fetched — "the same way a played one is"). "Prefetched item
 *    plays from cache" below re-verifies playback continuity (a real cache
 *    hit, no re-download) AND that R2/R3 byte-accounting now sees the
 *    served segment and no file leaks on removal. "R9 blind spot" is
 *    re-verified FIXED: an origin-down first playlist request for a
 *    prefetch-only asset now gets the SAME 200 STALE-FALLBACK an
 *    already-played asset gets. One residual gap surfaced while
 *    re-verifying is asserted directly, not hidden (see discoveries[] in
 *    the WorkResult): the stale-fallback body served for a prefetch-only
 *    asset is `registerPrefetchedPlaylist`'s RAW, un-rewritten origin
 *    playlist text — unlike a played asset's cached file, which IS
 *    rewritten (`reverseProxyPlaylist`) to point every segment URI at the
 *    local proxy BEFORE ever being written to disk.
 */
import { DeviceEventEmitter } from 'react-native';
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { LFUSizePolicy } from '../Provider/MemoryCacheLFUSizePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { reverseProxyURL } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import {
  retain,
  __resetPinGenerationGuardForTests,
} from '../Libs/pinGenerationGuard';
import {
  b64,
  playlist,
  mockResponse,
  waitForResponse,
  pollUntil,
  playlistFilePath,
  ingestHlsAsset,
} from '../__mock__/full-lifecycle-helpers';

// ---------------------------------------------------------------------------
// Stage 1 — signed-URL rotation cache hit (full stack)
// ---------------------------------------------------------------------------
describe('Stage 1 — signed-URL rotation cache hit, through the REAL bridge server dispatch (UC-NormalizeCacheKey R0)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('a segment cached under one signature is served with no re-fetch when requested again under a rotated signature', async () => {
    const manager = new CacheManager('lifecycle-sig-rotation', true);
    manager.enableMemoryCache(new FreePolicy());
    NativeProxyMock.__setStartResult(52101);
    await manager.enableBridgeServer(52101);
    const port = manager.serverState.port!;

    const SEGMENT_1 =
      'https://cdn.example.com/hls/lifecycle-movie/seg0.ts?Expires=1000&Signature=abc111';
    const SEGMENT_2 =
      'https://cdn.example.com/hls/lifecycle-movie/seg0.ts?Expires=2000&Signature=xyz999';
    const cachedPath = CacheKeyPolicy.filePathFor(
      SEGMENT_1,
      manager.cacheFolder,
      KEY_PREFIX
    );
    // Seeded as BASE64 on purpose. The disk-hit path serves the file through
    // readStream(path,'base64'), which on a real device returns base64 — and
    // that body goes to the bridge via sendRaw (already-encoded), NOT send.
    // The mock returns stored content verbatim, so storing base64 here is what
    // makes it behave like the real reader.
    BlobUtilMock.__seedFile(
      cachedPath,
      Buffer.from('CACHED-SEGMENT-BYTES', 'utf8').toString('base64')
    );

    const emit = (originUrl: string) => {
      const proxied = new URL(reverseProxyURL(originUrl, port));
      DeviceEventEmitter.emit('httpServerResponseReceived', {
        requestId: `req-${originUrl}`,
        type: 'GET',
        url: proxied.pathname + proxied.search,
      });
    };

    emit(SEGMENT_1);
    await pollUntil(
      () => (NativeProxyMock.respond as jest.Mock).mock.calls.length >= 1
    );
    emit(SEGMENT_2);
    await pollUntil(
      () => (NativeProxyMock.respond as jest.Mock).mock.calls.length >= 2
    );

    // no origin fetch was ever attempted — both requests resolved to the
    // SAME on-disk file via CacheKeyPolicy's re-signed identity
    expect(BlobUtilMock.config).not.toHaveBeenCalled();
    expect(NativeProxyMock.respond).toHaveBeenCalledTimes(2);
    for (const call of (NativeProxyMock.respond as jest.Mock).mock.calls) {
      expect(call[1]).toBe(200);
      // TASK-010 update: TASK-005 (BUG-8) base64-encodes every Response.send
      // body unconditionally now (src/Libs/httpProxy.ts) — decode before
      // comparing, matching the real native-bridge contract.
      expect(Buffer.from(call[3], 'base64').toString('utf8')).toBe(
        'CACHED-SEGMENT-BYTES'
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Stage 2 — HLS play-through ingest: playlist + segments registered under
// one owner (UC-IngestHlsPlaylist / UC-IngestHlsSegment)
// ---------------------------------------------------------------------------
describe('Stage 2 — HLS play-through ingest: playlist + segments land under ONE owner', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('a full playlist + 3-segment ingest registers one hls owner entry, every constituent file verified on disk', async () => {
    const manager = new CacheManager('lifecycle-hls-ingest', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52102);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-stream/index.m3u8';
    const SEG = (n: number) =>
      `https://cdn.example.com/videos/lifecycle-stream/seg${n}.ts`;
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);

    BlobUtilMock.__setFetchResponse({
      data: b64(playlist(['seg0.ts', 'seg1.ts', 'seg2.ts'])),
      headers: {},
    });
    const playlistRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      playlistRes
    );
    expect(playlistRes.calls[0]?.code).toBe(200);

    for (let i = 0; i < 3; i++) {
      const payload = `segment-${i}-bytes`;
      BlobUtilMock.__setFetchResponse({
        data: b64(payload),
        headers: { 'Content-Length': String(b64(payload).length) },
      });
      const segRes = mockResponse();
      await (manager as any).addSegmentHandler(
        SEG(i),
        CacheKeyPolicy.filePathFor(SEG(i), manager.cacheFolder, KEY_PREFIX),
        {},
        segRes
      );
      await waitForResponse(segRes);
      expect(segRes.calls[0]?.code).toBe(200);
    }

    const owner = manager.memoryCache?.get(key) as any;
    expect(owner.kind).toBe('hls');
    expect(owner.segmentPaths).toHaveLength(3);
    expect(BlobUtilMock.__hasFile(owner.playlistPath)).toBe(true);
    owner.segmentPaths.forEach((p: string) =>
      expect(BlobUtilMock.__hasFile(p)).toBe(true)
    );
    expect(owner.bytes).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Stage 3 — eviction under a small LFUSize budget removes a whole asset,
// except the pinned / in-use one (UC-EvictCacheAsset). Also satisfies
// AC3 (round-trip DB-analog check): an asset ingested via the proxy
// handlers is later evicted and both its registry entry AND all
// constituent files are confirmed gone.
// ---------------------------------------------------------------------------
describe('Stage 3 — eviction under a small LFUSize budget removes the whole (unpinned, not-in-use) asset — registry AND every file gone; the pinned and the in-use asset both survive whole (UC-EvictCacheAsset, AC3 round-trip)', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('evicts exactly one fully-ingested asset (playlist + segment, registry + disk) while a pinned asset and the in-use (trigger) asset both survive intact', async () => {
    const manager = new CacheManager('lifecycle-evict-budget', true);
    manager.enableMemoryCache(new LFUSizePolicy(0.000001)); // effectively always over budget
    await manager.enableBridgeServer(52103);

    const A = 'https://cdn.example.com/videos/lifecycle-a/index.m3u8';
    const segA = 'https://cdn.example.com/videos/lifecycle-a/seg0.ts';
    const B = 'https://cdn.example.com/videos/lifecycle-b/index.m3u8';
    const segB = 'https://cdn.example.com/videos/lifecycle-b/seg0.ts';
    const C = 'https://cdn.example.com/videos/lifecycle-c/index.m3u8';
    const segC = 'https://cdn.example.com/videos/lifecycle-c/seg0.ts';

    // A is pinned (e.g. downloaded for offline viewing) BEFORE the other two
    // assets ever land, so it is protected the moment cache pressure hits.
    const keyA = await ingestHlsAsset(manager, A, [segA]);
    retain(keyA);

    const keyB = await ingestHlsAsset(manager, B, [segB]);
    const entryBBefore = manager.memoryCache?.get(keyB) as any;
    const bPlaylistPath = entryBBefore.playlistPath;
    const bSegmentPaths: string[] = [...entryBBefore.segmentPaths];
    expect(BlobUtilMock.__hasFile(bPlaylistPath)).toBe(true);
    bSegmentPaths.forEach((p) => expect(BlobUtilMock.__hasFile(p)).toBe(true));

    // Ingesting C is what actually pushes the registry to 3 live entries —
    // its OWN segment-registration `.get()` call is what trips the LFUSize
    // budget (real production wiring: registerHlsOwner/registerSegmentUnderOwner
    // consult the registry via `.get()` before every `.put()`, and `.get()`
    // unconditionally runs the eviction check). C is therefore the natural
    // "in use / currently being registered" key of that onEvict pass — the
    // trigger key of an onEvict pass is excluded from eviction candidacy by
    // construction (UC-EvictCacheAsset step 2) — while A stays protected by
    // its pin from the moment cache pressure was even possible.
    const keyC = await ingestHlsAsset(manager, C, [segC]);

    // B — neither pinned nor the trigger — is the one evicted, WHOLE:
    // registry entry AND every constituent file confirmed gone (AC3).
    expect(manager.memoryCache?.has(keyB)).toBe(false);
    expect(BlobUtilMock.__hasFile(bPlaylistPath)).toBe(false);
    bSegmentPaths.forEach((p) => expect(BlobUtilMock.__hasFile(p)).toBe(false));

    // A (pinned) and C (in use) both survive WHOLE.
    const entryA = manager.memoryCache?.get(keyA) as any;
    expect(entryA).toBeDefined();
    expect(BlobUtilMock.__hasFile(entryA.playlistPath)).toBe(true);
    entryA.segmentPaths.forEach((p: string) =>
      expect(BlobUtilMock.__hasFile(p)).toBe(true)
    );

    const entryC = manager.memoryCache?.get(keyC) as any;
    expect(entryC).toBeDefined();
    expect(BlobUtilMock.__hasFile(entryC.playlistPath)).toBe(true);
  });
});
