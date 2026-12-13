/** full-lifecycle — remove mid-download and offline fallback (stages 4-5). */
import { CacheManager, CACHE_STATUS_EVENT } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { tempCachePathFor } from '../Libs/fileSystem';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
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
// Stage 4 — remove-mid-download cancels + no resurrection
// ---------------------------------------------------------------------------
describe('Stage 4 — remove-mid-download: a live-playlist re-poll in flight is discarded when the owner is removed mid-flight; no resurrection (UC-RemoveCacheAsset, R4)', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetPinGenerationGuardForTests();
  });

  it('removeCachedVideo bumps the owner generation while a playlist refresh is in flight — the late arrival is discarded, never re-registers the owner, still terminates the request', async () => {
    const manager = new CacheManager('lifecycle-remove-mid-flight', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52104);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-remove/index.m3u8';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);

    // 1. first ingest lands normally
    BlobUtilMock.__setFetchResponse({
      data: b64(playlist(['seg0.ts'])),
      headers: {},
    });
    const firstRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      firstRes
    );
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);

    // 2. a second, in-flight refresh (e.g. a live-playlist poll) — held open
    let resolveRefresh: (v: any) => void = () => {};
    (manager as any)._sessionTask.dataTask = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        })
    );
    const secondRes = mockResponse();
    const pending = (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      secondRes
    );

    // 3. remove fires WHILE the refresh is in flight
    await manager.removeCachedVideo(PLAYLIST_URL);
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);
    expect(BlobUtilMock.__hasFile(filePath)).toBe(false);

    // 4. the refresh "arrives" late with a clean, verifiable body
    resolveRefresh({
      data: b64(playlist(['seg0.ts', 'seg1.ts'])),
      respInfo: { status: 200, headers: {} },
    });
    await pending;

    // 5. discarded by the generation guard — never promoted, owner never
    // resurrected; the request still terminates in a defined response (R10)
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);
    expect(secondRes.calls).toHaveLength(1);
    expect(secondRes.calls[0]?.code).toBe(502); // no cache to fall back to — owner was just removed
  });

  it("removeCachedVideo mid-flight also discards a segment fetch already in flight for that owner (BUG-1 fix, r2-a1): both writeTemp's downloading-mark and verifyAndPromote's checkPromote guard now key consistently on the OWNER throughout the temp-write/verify window, so the late-arriving segment write is discarded — no untracked file is left on disk (R4, no resurrection)", async () => {
    const manager = new CacheManager(
      'lifecycle-remove-mid-segment-discovery',
      true
    );
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52105);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-remove3/index.m3u8';
    const SEGMENT_URL =
      'https://cdn.example.com/videos/lifecycle-remove3/seg0.ts';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const segmentFilePath = CacheKeyPolicy.filePathFor(
      SEGMENT_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );

    BlobUtilMock.__setFetchResponse({
      data: b64(playlist(['seg0.ts'])),
      headers: {},
    });
    const pRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      pRes
    );

    const originalDataTask = (manager as any)._sessionTask.dataTask.bind(
      (manager as any)._sessionTask
    );
    let resolveSegmentFetch: (v: any) => void = () => {};
    (manager as any)._sessionTask.dataTask = jest.fn(
      (url: string, options: any, callback?: any) => {
        if (url === SEGMENT_URL) {
          return new Promise((resolve) => {
            resolveSegmentFetch = resolve;
          });
        }
        return originalDataTask(url, options, callback);
      }
    );
    const segRes = mockResponse();
    (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath,
      {},
      segRes
    );
    await waitFor(() =>
      ((manager as any)._sessionTask.dataTask as jest.Mock).mock.calls.some(
        ([u]: [string]) => u === SEGMENT_URL
      )
    );

    await manager.removeCachedVideo(PLAYLIST_URL);
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);

    const lateBody = b64('late-segment-bytes');
    BlobUtilMock.__seedFile(tempCachePathFor(segmentFilePath), lateBody);
    resolveSegmentFetch({
      respInfo: { headers: { 'Content-Length': String(lateBody.length) } },
    });
    await waitForResponse(segRes);

    // BUG-1 fix, verified: writeTemp's downloading-mark AND
    // verifyAndPromote's checkPromote guard both now key off `ownerKey`
    // (ProxyCacheManager.ts addSegmentHandler) — removeCachedVideo already
    // bumped the OWNER's generation before this late write settles, so the
    // stale-generation check correctly discards the promote. No leaked file.
    expect(BlobUtilMock.__hasFile(segmentFilePath)).toBe(false); // NOT leaked — R4 holds
    expect(manager.memoryCache?.has(ownerKey)).toBe(false); // registry stayed absent, as before
  });
});

// ---------------------------------------------------------------------------
// Stage 5 — offline playlist fallback for an already-ingested asset
// ---------------------------------------------------------------------------
describe('Stage 5 — offline playlist fallback for an already-ingested (played) asset (UC-IngestHlsPlaylist R9)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it('origin unreachable on a refresh serves the last verified cached playlist byte-for-byte (200 STALE-FALLBACK)', async () => {
    const manager = new CacheManager('lifecycle-offline-fallback', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(52106);

    const PLAYLIST_URL =
      'https://cdn.example.com/videos/lifecycle-offline/index.m3u8';
    const key = CacheKeyPolicy.keyFor(PLAYLIST_URL);
    const filePath = playlistFilePath(manager, PLAYLIST_URL);
    const statusEvents = recordEvents(CACHE_STATUS_EVENT);

    BlobUtilMock.__setFetchResponse({
      data: b64(playlist(['seg0.ts'])),
      headers: {},
    });
    const first = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      filePath,
      {},
      first
    );
    expect(first.calls[0]?.code).toBe(200);
    const cachedBody = first.calls[0]?.body;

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
});
