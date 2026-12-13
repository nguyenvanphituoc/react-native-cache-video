/** full-lifecycle — window prefetch, ranged segments, prefetch-only eviction (stages 6, 8, 9). */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { tempCachePathFor } from '../Libs/fileSystem';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { absoluteFilePath } from '../Utils/util';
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
  ingestHlsAsset,
} from '../__mock__/full-lifecycle-helpers';

// ---------------------------------------------------------------------------
// Stage 6 — window prefetch warms upcoming items and cancels the one
// scrolled past, through CacheManager.setActiveWindow (D7, live end-to-end)
// ---------------------------------------------------------------------------
describe('Stage 6 — window prefetch warms upcoming items and cancels the one scrolled past, through CacheManager.setActiveWindow (D7 forwarder, live end-to-end)', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('setActiveWindow drains real downloads to disk for items still in the window and cancels the one that scrolls out before it ever starts', async () => {
    const manager = new CacheManager('lifecycle-prefetch-window', true);
    manager.enableMemoryCache(new FreePolicy());

    const CURRENT = 'https://cdn.example.com/videos/lifecycle-w0.mp4';
    const NEXT1 = 'https://cdn.example.com/videos/lifecycle-w1.mp4';
    const NEXT2 = 'https://cdn.example.com/videos/lifecycle-w2.mp4';

    const originalDataTask = (manager as any)._sessionTask.dataTask.bind(
      (manager as any)._sessionTask
    );
    let resolveCurrent: (v: any) => void = () => {};
    const cancelSpy = jest.spyOn((manager as any)._sessionTask, 'cancelTask');
    (manager as any)._sessionTask.dataTask = jest.fn(
      (url: string, options: any, callback?: any) => {
        if (url === CURRENT) {
          const pending: any = new Promise((resolve) => {
            resolveCurrent = resolve;
          });
          pending.cancel = jest.fn();
          pending.progress = jest.fn(() => pending);
          return pending;
        }
        return originalDataTask(url, options, callback);
      }
    );

    const next1Payload = 'v'.repeat(50);
    BlobUtilMock.__setFetchResponse({
      data: next1Payload,
      headers: { 'Content-Length': '50' },
    });

    // feed scroll: CURRENT is playing (index 0), NEXT1/NEXT2 are ahead in
    // the window — driven ONLY through the public CacheManager surface (D7).
    manager.setActiveWindow([CURRENT, NEXT1, NEXT2], 0, {
      ahead: 2,
      behind: 0,
    });

    // the serial runner's own drain() only reaches its first `dataTask` call
    // after yielding at least one microtask (`kickDrain` is fire-and-forget)
    // — wait for CURRENT's download to actually have STARTED before scrolling
    // past NEXT2, otherwise the scroll-past below would race ahead of the
    // runner ever calling dataTask for CURRENT at all.
    await waitFor(() =>
      ((manager as any)._sessionTask.dataTask as jest.Mock).mock.calls.some(
        ([u]: [string]) => u === CURRENT
      )
    );

    // NEXT2 hasn't started yet (the serial runner is stalled on CURRENT) —
    // scroll past it before it ever begins.
    manager.setActiveWindow([CURRENT, NEXT1], 0, { ahead: 1, behind: 0 });
    expect(cancelSpy).toHaveBeenCalledWith(NEXT2);

    // let CURRENT "arrive" so the runner can move on to NEXT1
    const currentFinalPath = CacheKeyPolicy.filePathFor(
      CURRENT,
      manager.cacheFolder,
      KEY_PREFIX
    );
    BlobUtilMock.__seedFile(tempCachePathFor(currentFinalPath), 'c'.repeat(20));
    resolveCurrent({ respInfo: { headers: { 'Content-Length': '20' } } });

    const next1FinalPath = CacheKeyPolicy.filePathFor(
      NEXT1,
      manager.cacheFolder,
      KEY_PREFIX
    );
    await waitFor(() => BlobUtilMock.__hasFile(next1FinalPath));

    // NEXT1 (still in the window) was warmed for real — a genuine disk
    // write through the D7 forwarder → real PrefetchWindow → real
    // verified-write chain, not a mocked stand-in.
    expect(BlobUtilMock.__hasFile(next1FinalPath)).toBe(true);
    // NEXT2 (scrolled past before it started) never downloaded.
    const next2FinalPath = CacheKeyPolicy.filePathFor(
      NEXT2,
      manager.cacheFolder,
      KEY_PREFIX
    );
    expect(BlobUtilMock.__hasFile(next2FinalPath)).toBe(false);
  }, 15000);
});

// ---------------------------------------------------------------------------
// Stage 8 — ranged-segment-round-trip: a byte-range request lands on a
// range-suffixed path with a 206 response, and an identical second request
// is a genuine disk hit (TASK-010, UC-RangedSegmentCacheWrite, BUG-9
// regression net; stage-ranged-segment-round-trip).
// ---------------------------------------------------------------------------
describe('Stage 8 — ranged-segment-round-trip (stage-ranged-segment-round-trip, UC-RangedSegmentCacheWrite)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('a Range request writes to a range-suffixed path and responds 206; an identical second request is served from disk with no re-fetch', async () => {
    const manager = new CacheManager('lifecycle-ranged-segment', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52111);

    // addSegmentHandler's disk-miss branch only proceeds past
    // OWNER_ASSET_MISSING once an owner is registered (`_lastHlsOwnerKey`)
    // — ingest the playlist first, matching every other segment-serving
    // stage's own convention (Stage 1/2/7).
    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-ranged/index.m3u8';
    await ingestHlsAsset(manager, PLAYLIST_URL, []);

    const SEG_URL = 'https://cdn.example.com/videos/lifecycle-ranged/seg0.ts';
    const basePath = CacheKeyPolicy.filePathFor(
      SEG_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const RANGE = 'bytes=0-9';
    const suffixedPath = absoluteFilePath(basePath, { Range: RANGE });
    // genuinely range-suffixed — the same derivation the write path and a
    // later ranged read both use (INV-01).
    expect(suffixedPath).not.toBe(basePath);

    const payload = 'ranged-bytes';
    BlobUtilMock.__setFetchResponse({
      status: 206,
      data: b64(payload),
      headers: {
        'Content-Length': String(b64(payload).length),
        'Content-Range': `bytes 0-9/${payload.length}`,
      },
    });

    // 1. first Range request — real origin fetch, 206, lands at the
    // range-suffixed path (not the bare segment path).
    const firstRes = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_URL,
      basePath,
      { Range: RANGE },
      firstRes
    );
    await waitForResponse(firstRes);
    expect(firstRes.calls[0]?.code).toBe(206);
    expect(BlobUtilMock.__hasFile(suffixedPath)).toBe(true);
    // Step 7 (0.5.0): the origin's Content-Range reaches the player. A 206
    // WITHOUT this header is unusable — the player cannot place the bytes it
    // just received, so seeking stays broken however correct the cache write
    // was. This is the assertion that was impossible before the native
    // `respond` gained a header channel.
    expect(firstRes.calls[0]?.headers).toEqual({
      'Content-Range': `bytes 0-9/${payload.length}`,
    });

    // 2. an identical second Range request is a disk hit — no new origin
    // fetch (config().fetch call count unchanged), served straight off disk.
    const fetchCallsBefore = (BlobUtilMock.config as jest.Mock).mock.calls
      .length;
    const secondRes = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_URL,
      basePath,
      { Range: RANGE },
      secondRes
    );
    await waitForResponse(secondRes);
    // UC-RangedCacheHitContentRange (TASK-007): the first request's MISS
    // persisted this segment's total (Content-Range's total, above) to the
    // SegmentTotalLengthRecord side map — the disk-hit branch now answers a
    // repeat ranged request with 206 + a reconstructed Content-Range,
    // instead of the pre-A3 bare 200.
    expect(secondRes.calls[0]?.code).toBe(206);
    expect(secondRes.calls[0]?.headers).toEqual({
      'Content-Range': `bytes 0-9/${payload.length}`,
    });
    expect((BlobUtilMock.config as jest.Mock).mock.calls.length).toBe(
      fetchCallsBefore
    ); // no re-fetch — a genuine cache hit
  });
});

// ---------------------------------------------------------------------------
// Stage 9 — prefetch-only-evict-clean: an asset prefetched but never played
// leaves zero files and no registry entry after evict (TASK-010,
// UC-PrefetchSegmentRegistration INV-02, BUG-10 regression net;
// stage-prefetch-only-evict-clean).
// ---------------------------------------------------------------------------
describe('Stage 9 — prefetch-only-evict-clean (stage-prefetch-only-evict-clean, UC-PrefetchSegmentRegistration)', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('prefetching segments for an asset that is never played, then evicting it, leaves zero files on disk and clears the registry entry', async () => {
    const manager = new CacheManager('lifecycle-prefetch-evict-clean', true);
    manager.enableMemoryCache(new FreePolicy());

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-prefetch-evict/index.m3u8';
    const SEG0 =
      'https://cdn.example.com/videos/lifecycle-prefetch-evict/seg0.ts';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const seg0Path = CacheKeyPolicy.filePathFor(
      SEG0,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const playlistPath = playlistFilePath(manager, PLAYLIST_URL);

    BlobUtilMock.__queueFetchResponse({
      data: b64(playlist(['seg0.ts'])),
      headers: {},
    });
    const seg0Payload = 'prefetch-only-seg0-bytes';
    BlobUtilMock.__queueFetchResponse({
      data: b64(seg0Payload),
      headers: { 'Content-Length': String(b64(seg0Payload).length) },
    });

    // prefetch only — this asset is NEVER played (no addPlaylistHandler /
    // addSegmentHandler call through it at all, unlike Stage 7).
    manager.setActiveWindow([PLAYLIST_URL], 0, {
      ahead: 0,
      behind: 0,
      segmentCount: 1,
    });
    await waitFor(() => BlobUtilMock.__hasFile(seg0Path));

    // the asset is registered and its files genuinely landed on disk.
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);
    expect(BlobUtilMock.__hasFile(playlistPath)).toBe(true);
    expect(BlobUtilMock.__hasFile(seg0Path)).toBe(true);

    await manager.removeCachedVideo(PLAYLIST_URL);

    // INV-02: zero files remain, registry cleared — a prefetch-only asset
    // is cleaned up exactly like a played one, never leaked.
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);
    expect(BlobUtilMock.__hasFile(playlistPath)).toBe(false);
    expect(BlobUtilMock.__hasFile(seg0Path)).toBe(false);
  }, 15000);
});
