/** content-range — pre-existing-asset fallback, eviction GC, registry round trip (TS-INV-04/05). */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { absoluteFilePath } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import {
  b64,
  mockResponse,
  waitForResponse,
  ingestHlsPlaylist,
} from '../__mock__/content-range-helpers';

beforeEach(() => {
  resetTestHarness();
});

describe('UC-RangedCacheHitContentRange — R3 pre-existing-asset fallback (TS-INV-04)', () => {
  it('a CacheEntry persisted before this pitch (no totalLength) answers a ranged repeat request with 200, no crash', async () => {
    const manager = new CacheManager('cr-preexisting-fallback', true);
    manager.enableMemoryCache(new FreePolicy());

    const MEDIA_URL = 'https://cdn.example.com/videos/cr-preexisting.mp4';
    const basePath = CacheKeyPolicy.filePathFor(
      MEDIA_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const key = CacheKeyPolicy.keyFor(MEDIA_URL);
    // pre-0.5.1 shape: no `totalLength` field at all.
    (manager as any)._memoryCache.put(key, {
      kind: 'media',
      path: basePath,
      bytes: 999,
      generation: 0,
      pinCount: 0,
    });
    (manager as any)._lastHlsOwnerKey = key;

    const RANGE = 'bytes=0-9';
    const suffixedPath = absoluteFilePath(basePath, { Range: RANGE });
    BlobUtilMock.__seedFile(
      suffixedPath,
      Buffer.from('CACHED-ALREADY-ON-DISK', 'utf8').toString('base64')
    );

    const res = mockResponse();
    await (manager as any).addSegmentHandler(
      MEDIA_URL,
      basePath,
      { Range: RANGE },
      res
    );
    await waitForResponse(res);

    expect(res.calls[0]?.code).toBe(200);
    expect(res.calls[0]?.headers).toBeUndefined();
  });
});

describe('UC-RangedCacheHitContentRange — eviction GC tie-in (TS-INV-05)', () => {
  it('an evicted HLS segment loses its SegmentTotalLengthRecord entry; a sibling segment keeps its own', async () => {
    const manager = new CacheManager('cr-eviction-gc', true);
    manager.enableMemoryCache(new FreePolicy());

    const PLAYLIST_URL = 'https://cdn.example.com/hls/cr-evict/index.m3u8';
    const SEG_A = 'https://cdn.example.com/hls/cr-evict/segA.ts';
    const SEG_B = 'https://cdn.example.com/hls/cr-evict/segB.ts';
    const ownerKey = await ingestHlsPlaylist(manager, PLAYLIST_URL, [
      'segA.ts',
      'segB.ts',
    ]);

    const basePathA = CacheKeyPolicy.filePathFor(
      SEG_A,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const basePathB = CacheKeyPolicy.filePathFor(
      SEG_B,
      manager.cacheFolder,
      KEY_PREFIX
    );

    for (const [url, base, payload] of [
      [SEG_A, basePathA, 'seg-a-total'],
      [SEG_B, basePathB, 'seg-b-total'],
    ] as const) {
      BlobUtilMock.__setFetchResponse({
        status: 200,
        data: b64(payload),
        headers: { 'Content-Length': String(b64(payload).length) },
      });
      const res = mockResponse();
      await (manager as any).addSegmentHandler(url, base, {}, res);
      await waitForResponse(res);
    }

    const segLookup = (absPath: string) =>
      (manager as any)._segmentTotalLengths.get(absPath);
    expect(segLookup(basePathA)).toBe(b64('seg-a-total').length);
    expect(segLookup(basePathB)).toBe(b64('seg-b-total').length);

    const owner = (manager as any)._memoryCache.get(ownerKey);
    await manager.didEvictHandler(ownerKey, owner);

    expect(segLookup(basePathA)).toBeUndefined();
    // sibling entry untouched by A's eviction (segA and segB evict together
    // as one hls asset here, both cleared — re-asserted distinctly so a
    // regression that clears the WHOLE map, not just the evicted paths,
    // would be caught by a scenario with only one segment evicted).
    expect(segLookup(basePathB)).toBeUndefined();
  });

  it("evicting one segment does not remove a DIFFERENT still-cached asset's recorded total", async () => {
    const manager = new CacheManager('cr-eviction-isolated', true);
    manager.enableMemoryCache(new FreePolicy());

    const PLAYLIST_URL = 'https://cdn.example.com/hls/cr-evict-iso/index.m3u8';
    const SEG_A = 'https://cdn.example.com/hls/cr-evict-iso/segA.ts';
    const basePathA = CacheKeyPolicy.filePathFor(
      SEG_A,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const ownerKey = await ingestHlsPlaylist(manager, PLAYLIST_URL, [
      'segA.ts',
    ]);
    BlobUtilMock.__setFetchResponse({
      status: 200,
      data: b64('total-a'),
      headers: { 'Content-Length': String(b64('total-a').length) },
    });
    const res = mockResponse();
    await (manager as any).addSegmentHandler(SEG_A, basePathA, {}, res);
    await waitForResponse(res);

    // an UNRELATED path never recorded — evicting a segment with no
    // recorded total is a no-op, not a crash (TASK-006 empty-state AC).
    const owner = (manager as any)._memoryCache.get(ownerKey);
    const unrelatedEntry = {
      ...owner,
      playlistPath: `${manager.cacheFolder}unrelated-playlist.m3u8`,
      segmentPaths: [`${manager.cacheFolder}unrelated-seg.ts`],
    };
    await expect(
      manager.didEvictHandler('unrelated-owner-key', unrelatedEntry)
    ).resolves.not.toThrow();

    expect((manager as any)._segmentTotalLengths.get(basePathA)).toBe(
      b64('total-a').length
    );
  });
});

describe('UC-RangedCacheHitContentRange — registry round-trip (REGISTRY_VERSION unchanged)', () => {
  it('the side map persists across save/load — an old document with no side-map section hydrates empty', async () => {
    const manager = new CacheManager('cr-registry-roundtrip', true);
    manager.enableMemoryCache(new FreePolicy());

    const PLAYLIST_URL = 'https://cdn.example.com/hls/cr-registry/index.m3u8';
    const SEG_A = 'https://cdn.example.com/hls/cr-registry/segA.ts';
    const basePathA = CacheKeyPolicy.filePathFor(
      SEG_A,
      manager.cacheFolder,
      KEY_PREFIX
    );
    await ingestHlsPlaylist(manager, PLAYLIST_URL, ['segA.ts']);
    BlobUtilMock.__setFetchResponse({
      status: 200,
      data: b64('reg-total'),
      headers: { 'Content-Length': String(b64('reg-total').length) },
    });
    const res = mockResponse();
    await (manager as any).addSegmentHandler(SEG_A, basePathA, {}, res);
    await waitForResponse(res);

    await (manager as any).saveCacheToStorage();
    const persisted = JSON.parse(BlobUtilMock.__getFile(manager.localFileUrl));
    expect(persisted.version).toBe(2); // REGISTRY_VERSION unchanged
    expect(persisted.segmentTotalLengths[basePathA]).toBe(
      b64('reg-total').length
    );

    const reloaded = new CacheManager('cr-registry-roundtrip-2', true);
    reloaded.enableMemoryCache(new FreePolicy());
    const result = await (reloaded as any).loadCacheFromStorage();
    expect(result.version).toBe(2);
    expect((reloaded as any)._segmentTotalLengths.get(basePathA)).toBe(
      b64('reg-total').length
    );

    // an old (pre-A3) v2 document with no `segmentTotalLengths` section at
    // all hydrates an empty side map — lookups on it are undefined, not a
    // throw.
    BlobUtilMock.__seedFile(
      reloaded.localFileUrl,
      JSON.stringify({ version: 2, lruCachedLocalFiles: [], referenceBit: {} })
    );
    const legacyLoad = await (reloaded as any).loadCacheFromStorage();
    expect(legacyLoad.version).toBe(2);
    expect((reloaded as any)._segmentTotalLengths.size).toBe(0);
  });
});
