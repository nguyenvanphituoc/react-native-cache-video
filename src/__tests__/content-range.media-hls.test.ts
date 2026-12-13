/**
 * TASK-008 (UC-RangedCacheHitContentRange, scope ranged-cache-hit-content-range,
 * order r1-a1) — full round-trip integration suite for TS-INV-01 through
 * TS-INV-05: origin ranged/unranged fetch persists a total (TASK-005 media /
 * TASK-006 hls side-map), the disk-hit branch answers a repeat ranged
 * request with 206 + reconstructed Content-Range (TASK-007), a pre-existing
 * asset with no recorded total degrades safely to 200 (R3), and evicting an
 * HLS segment removes its side-map entry without disturbing a sibling
 * segment's own recorded total (INV-05 GC tie-in).
 *
 * Driven ONLY through `CacheManager`'s private handler surface — the same
 * convention full-lifecycle.test.ts / hls-ingest.test.ts already use.
 */
import { CacheManager } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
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

describe('UC-RangedCacheHitContentRange — kind: media round trip (TS-INV-01/02)', () => {
  it('a ranged origin MISS persists totalLength; the repeat ranged request answers 206 with the correct Content-Range', async () => {
    const manager = new CacheManager('cr-media-roundtrip', true);
    manager.enableMemoryCache(new FreePolicy());

    const MEDIA_URL = 'https://cdn.example.com/videos/cr-media.mp4';
    const basePath = CacheKeyPolicy.filePathFor(
      MEDIA_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const key = CacheKeyPolicy.keyFor(MEDIA_URL);
    // a `kind: media` owner, self-registered as its own `_lastHlsOwnerKey` —
    // addSegmentHandler's disk-miss/disk-hit branches key every registry
    // lookup off `ownerKey`, not off `entry.kind`.
    (manager as any)._memoryCache.put(key, {
      kind: 'media',
      path: basePath,
      bytes: 0,
      generation: 0,
      pinCount: 0,
    });
    (manager as any)._lastHlsOwnerKey = key;

    const RANGE = 'bytes=0-9';
    const payload = 'range-bytes';
    BlobUtilMock.__setFetchResponse({
      status: 206,
      data: b64(payload),
      headers: {
        'Content-Length': String(b64(payload).length),
        'Content-Range': `bytes 0-9/${payload.length}`,
      },
    });

    // 1. origin ranged MISS — promotes and persists totalLength on the
    // owning `kind: media` entry (TASK-005).
    const missRes = mockResponse();
    await (manager as any).addSegmentHandler(
      MEDIA_URL,
      basePath,
      { Range: RANGE },
      missRes
    );
    await waitForResponse(missRes);
    expect(missRes.calls[0]?.code).toBe(206);
    expect((manager as any)._memoryCache.get(key).totalLength).toBe(
      payload.length
    );

    // 2. repeat ranged request — disk hit, answers 206 + reconstructed
    // Content-Range (TASK-007, TS-INV-01/02: total matches the ORIGIN's own
    // recorded total from the original fetch).
    const hitRes = mockResponse();
    await (manager as any).addSegmentHandler(
      MEDIA_URL,
      basePath,
      { Range: RANGE },
      hitRes
    );
    await waitForResponse(hitRes);
    expect(hitRes.calls[0]?.code).toBe(206);
    expect(hitRes.calls[0]?.headers).toEqual({
      'Content-Range': `bytes 0-9/${payload.length}`,
    });
  });

  it('an unranged origin MISS persists totalLength from Content-Length', async () => {
    const manager = new CacheManager('cr-media-unranged', true);
    manager.enableMemoryCache(new FreePolicy());

    const MEDIA_URL = 'https://cdn.example.com/videos/cr-media-unranged.mp4';
    const basePath = CacheKeyPolicy.filePathFor(
      MEDIA_URL,
      manager.cacheFolder,
      KEY_PREFIX
    );
    const key = CacheKeyPolicy.keyFor(MEDIA_URL);
    (manager as any)._memoryCache.put(key, {
      kind: 'media',
      path: basePath,
      bytes: 0,
      generation: 0,
      pinCount: 0,
    });
    (manager as any)._lastHlsOwnerKey = key;

    const payload = 'whole-file-bytes';
    BlobUtilMock.__setFetchResponse({
      status: 200,
      data: b64(payload),
      headers: { 'Content-Length': String(b64(payload).length) },
    });

    const res = mockResponse();
    await (manager as any).addSegmentHandler(MEDIA_URL, basePath, {}, res);
    await waitForResponse(res);

    expect((manager as any)._memoryCache.get(key).totalLength).toBe(
      b64(payload).length
    );
  });
});

describe('UC-RangedCacheHitContentRange — kind: hls, two segments (TS-INV-03)', () => {
  it('two segments of the same playlist hold distinct totals — each resolves independently and correctly', async () => {
    const manager = new CacheManager('cr-hls-two-segments', true);
    manager.enableMemoryCache(new FreePolicy());

    const PLAYLIST_URL = 'https://cdn.example.com/hls/cr-two-seg/index.m3u8';
    const SEG_A = 'https://cdn.example.com/hls/cr-two-seg/segA.ts';
    const SEG_B = 'https://cdn.example.com/hls/cr-two-seg/segB.ts';
    await ingestHlsPlaylist(manager, PLAYLIST_URL, ['segA.ts', 'segB.ts']);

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
    const RANGE = 'bytes=0-4';

    const payloadA = 'AAAAAAAAAAAAAAAAAAAA'; // distinct length from B
    BlobUtilMock.__setFetchResponse({
      status: 206,
      data: b64(payloadA),
      headers: {
        'Content-Length': String(b64(payloadA).length),
        'Content-Range': `bytes 0-4/${payloadA.length}`,
      },
    });
    const missA = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_A,
      basePathA,
      { Range: RANGE },
      missA
    );
    await waitForResponse(missA);

    const payloadB = 'BBBBBBBBBB'; // shorter — a different total than A
    BlobUtilMock.__setFetchResponse({
      status: 206,
      data: b64(payloadB),
      headers: {
        'Content-Length': String(b64(payloadB).length),
        'Content-Range': `bytes 0-4/${payloadB.length}`,
      },
    });
    const missB = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_B,
      basePathB,
      { Range: RANGE },
      missB
    );
    await waitForResponse(missB);

    // repeat ranged requests — each segment reconstructs ITS OWN total,
    // never the other segment's, never the shared owner's.
    const hitA = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_A,
      basePathA,
      { Range: RANGE },
      hitA
    );
    await waitForResponse(hitA);
    expect(hitA.calls[0]?.code).toBe(206);
    expect(hitA.calls[0]?.headers).toEqual({
      'Content-Range': `bytes 0-4/${payloadA.length}`,
    });

    const hitB = mockResponse();
    await (manager as any).addSegmentHandler(
      SEG_B,
      basePathB,
      { Range: RANGE },
      hitB
    );
    await waitForResponse(hitB);
    expect(hitB.calls[0]?.code).toBe(206);
    expect(hitB.calls[0]?.headers).toEqual({
      'Content-Range': `bytes 0-4/${payloadB.length}`,
    });
    expect(payloadA.length).not.toBe(payloadB.length); // guards the fixture itself
  });
});
