/** hls-ingest — UC-IngestHlsSegment (TASK-008). */
import { CacheManager } from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { tempCachePathFor } from '../Libs/fileSystem';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import {
  PLAYLIST_URL,
  SEGMENT_URL,
  SEGMENT_URL_2,
  SEGMENT_URL_3,
  b64,
  SAMPLE_PLAYLIST,
  mockResponse,
  waitForResponse,
  waitFor,
  newReadyManager,
  playlistFilePath,
} from '../__mock__/hls-ingest-helpers';

describe('UC-IngestHlsSegment — Test Surface (TASK-008)', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  async function ingestPlaylist(manager: CacheManager) {
    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: {},
    });
    const res = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST_URL,
      playlistFilePath(manager, PLAYLIST_URL),
      {},
      res
    );
    return CacheKeyPolicy.keyFor(PLAYLIST_URL);
  }

  const segmentFilePath = (manager: CacheManager, url: string) =>
    CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

  it('TS-ERR-OWNER_ASSET_MISSING: segment requested before its playlist was ever ingested → 404, response sent, no crash', async () => {
    const manager = await newReadyManager('hls-segment-owner-missing');
    const res = mockResponse();

    await (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath(manager, SEGMENT_URL),
      {},
      res
    );
    await waitForResponse(res);

    expect(res.calls).toEqual([
      { method: 'send', code: 404, body: 'OWNER_ASSET_MISSING' },
    ]);
  });

  it('TS-ERR-SEGMENT_WRITE_FAILED: origin fetch fails for a segment → 500, not added to segmentPaths, response sent', async () => {
    const manager = await newReadyManager('hls-segment-write-failed');
    const ownerKey = await ingestPlaylist(manager);
    BlobUtilMock.__setFetchError(new Error('segment fetch failed'));
    const res = mockResponse();

    await (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath(manager, SEGMENT_URL),
      {},
      res
    );
    await waitForResponse(res);

    expect(res.calls).toEqual([
      { method: 'send', code: 500, body: 'SEGMENT_WRITE_FAILED' },
    ]);
    const owner = manager.memoryCache?.get(ownerKey) as any;
    expect(owner.segmentPaths).toEqual([]);
  });

  it('TS-INV-02 / boundary: three segments accumulate under one owner; a repeat request does NOT double-count bytes', async () => {
    const manager = await newReadyManager('hls-segment-accumulate');
    const ownerKey = await ingestPlaylist(manager);
    // baseline: registerHlsOwner seeds `bytes` with the playlist's own size
    // on creation — segment bytes accumulate ON TOP of that, not from zero.
    const playlistBytes = (manager.memoryCache?.get(ownerKey) as any).bytes;

    const segments = [SEGMENT_URL, SEGMENT_URL_2, SEGMENT_URL_3];
    const payloads = ['seg-zero-bytes', 'seg-one-bytes-x', 'seg-two-bytes-xy'];

    for (let i = 0; i < segments.length; i++) {
      // TASK-008: writeTemp/verifyAndPromote verify the temp file's size
      // against the origin's declared Content-Length before promoting —
      // must match what actually lands on disk (the raw fetched string).
      BlobUtilMock.__setFetchResponse({
        data: b64(payloads[i]!),
        headers: { 'Content-Length': String(b64(payloads[i]!).length) },
      });
      const res = mockResponse();
      await (manager as any).addSegmentHandler(
        segments[i],
        segmentFilePath(manager, segments[i]!),
        {},
        res
      );
      await waitForResponse(res);
      expect(res.calls[0]?.code).toBe(200);
    }

    const owner = manager.memoryCache?.get(ownerKey) as any;
    expect(owner.segmentPaths).toHaveLength(3);
    const expectedSegmentBytes = payloads.reduce(
      (sum, p) => sum + Buffer.byteLength(b64(p), 'base64'),
      0
    );
    const expectedBytes = playlistBytes + expectedSegmentBytes;
    expect(owner.bytes).toBe(expectedBytes);

    // repeat request for the FIRST segment — already on disk, served from
    // cache, no re-registration
    const repeatRes = mockResponse();
    await (manager as any).addSegmentHandler(
      segments[0],
      segmentFilePath(manager, segments[0]!),
      {},
      repeatRes
    );
    await waitForResponse(repeatRes);
    expect(repeatRes.calls[0]?.code).toBe(200);

    const ownerAfterRepeat = manager.memoryCache?.get(ownerKey) as any;
    expect(ownerAfterRepeat.segmentPaths).toHaveLength(3); // unchanged
    expect(ownerAfterRepeat.bytes).toBe(expectedBytes); // unchanged — no double count
  });

  it('TS-INV-03: success, discard (write-fail), and owner-missing branches each call the response exactly once', async () => {
    const manager = await newReadyManager('hls-segment-inv03');
    const ownerKey = await ingestPlaylist(manager);
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);

    // success
    BlobUtilMock.__setFetchResponse({
      data: b64('bytes'),
      headers: { 'Content-Length': String(b64('bytes').length) },
    });
    const successRes = mockResponse();
    await (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath(manager, SEGMENT_URL),
      {},
      successRes
    );
    await waitForResponse(successRes);
    expect(successRes.calls).toHaveLength(1);

    // discard: origin fails for a NEW segment
    BlobUtilMock.__setFetchError(new Error('down'));
    const discardRes = mockResponse();
    await (manager as any).addSegmentHandler(
      SEGMENT_URL_2,
      segmentFilePath(manager, SEGMENT_URL_2),
      {},
      discardRes
    );
    await waitForResponse(discardRes);
    expect(discardRes.calls).toHaveLength(1);

    // owner missing: a brand-new manager with no playlist ever ingested
    const bareManager = await newReadyManager('hls-segment-inv03-bare');
    const missingRes = mockResponse();
    await (bareManager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath(bareManager, SEGMENT_URL),
      {},
      missingRes
    );
    await waitForResponse(missingRes);
    expect(missingRes.calls).toHaveLength(1);
  });

  it('registers the segment under the owner asset (integration flow: playlist → segment)', async () => {
    const manager = await newReadyManager('hls-segment-integration');
    const ownerKey = await ingestPlaylist(manager);
    BlobUtilMock.__setFetchResponse({
      data: b64('segment-bytes'),
      headers: { 'Content-Length': String(b64('segment-bytes').length) },
    });
    const res = mockResponse();

    await (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segmentFilePath(manager, SEGMENT_URL),
      {},
      res
    );
    await waitForResponse(res);

    expect(res.calls[0]?.code).toBe(200);
    const owner = manager.memoryCache?.get(ownerKey) as any;
    expect(owner.segmentPaths).toEqual([segmentFilePath(manager, SEGMENT_URL)]);
    expect(owner.bytes).toBeGreaterThan(0);
  });

  // r2-a1 regression — BUG-1 (SC-AC-04/SC-AC-06/DW-4): a segment's
  // generation guard must observe the OWNER's live generation, not a
  // segment-local one that is never bumped anywhere. Mirrors the r1
  // discovery scenario (full-lifecycle.test.ts's now-superseded "addSegment
  // Handler's generation guard is keyed by the SEGMENT" test) but asserts
  // the FIXED outcome from inside this scope's own substrate.
  it('BUG-1 fix: a segment write still in flight when its owner is removed mid-download does NOT resurrect the file on disk (no-resurrection, R4)', async () => {
    const manager = await newReadyManager('hls-segment-bug1-fix');
    const PLAYLIST = 'https://cdn.example.com/videos/bug1-fix/index.m3u8';
    const SEGMENT = 'https://cdn.example.com/videos/bug1-fix/seg0.ts';
    const ownerKey = CacheKeyPolicy.keyFor(PLAYLIST);
    const segPath = segmentFilePath(manager, SEGMENT);

    BlobUtilMock.__setFetchResponse({
      data: b64(SAMPLE_PLAYLIST),
      headers: {},
    });
    const pRes = mockResponse();
    await (manager as any).addPlaylistHandler(
      PLAYLIST,
      playlistFilePath(manager, PLAYLIST),
      {},
      pRes
    );
    expect(manager.memoryCache?.has(ownerKey)).toBe(true);

    // stall the segment's origin fetch so removeCachedVideo can race it
    const originalDataTask = (manager as any)._sessionTask.dataTask.bind(
      (manager as any)._sessionTask
    );
    let resolveSegmentFetch: (v: any) => void = () => {};
    (manager as any)._sessionTask.dataTask = jest.fn(
      (url: string, options: any, callback?: any) => {
        if (url === SEGMENT) {
          return new Promise((resolve) => {
            resolveSegmentFetch = resolve;
          });
        }
        return originalDataTask(url, options, callback);
      }
    );

    const segRes = mockResponse();
    (manager as any).addSegmentHandler(SEGMENT, segPath, {}, segRes);
    await waitFor(() =>
      ((manager as any)._sessionTask.dataTask as jest.Mock).mock.calls.some(
        ([u]: [string]) => u === SEGMENT
      )
    );

    // owner removed WHILE the segment fetch is still in flight — bumps the
    // owner's generation (the value addSegmentHandler captured BEFORE the
    // fetch started is now stale).
    await manager.removeCachedVideo(PLAYLIST);
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);

    // the fetch "arrives" late with a clean, verifiable body
    const lateBody = b64('late-segment-bytes');
    BlobUtilMock.__seedFile(tempCachePathFor(segPath), lateBody);
    resolveSegmentFetch({
      respInfo: { headers: { 'Content-Length': String(lateBody.length) } },
    });
    await waitForResponse(segRes);

    // FIXED: verifyAndPromote's checkPromote now compares against the
    // OWNER's live (bumped) generation, so the late promote is discarded —
    // the file never lands on its final path, and the owner stays absent.
    expect(BlobUtilMock.__hasFile(segPath)).toBe(false);
    expect(manager.memoryCache?.has(ownerKey)).toBe(false);
    // still ends in exactly one defined response (R10) — the discard path
    // still serves the player its bytes for THIS request.
    expect(segRes.calls).toHaveLength(1);
    expect(segRes.calls[0]?.code).toBe(200);
  });

  // r2-a1 regression — BUG-2 (SC-AC-03/DW-3): a segment served from the
  // "already on disk" fast path (e.g. a prefetched-but-never-registered
  // file) must be registered under its owner — bytes + segmentPaths — not
  // silently served unaccounted.
  it('BUG-2 fix: a segment already on disk with no prior registration (e.g. prefetched) is registered under the owner on the disk-first fast path', async () => {
    const manager = await newReadyManager('hls-segment-bug2-fix');
    const ownerKey = await ingestPlaylist(manager);
    const bytesBeforeSegment = (manager.memoryCache?.get(ownerKey) as any)
      .bytes;

    const segPath = segmentFilePath(manager, SEGMENT_URL);
    // simulate a segment prefetched straight to disk (PrefetchWindow's own
    // path) WITHOUT ever going through addSegmentHandler's registration —
    // the exact D6/BUG-2 starting condition.
    const prefetchedBody = b64('prefetched-bytes-not-registered');
    BlobUtilMock.__seedFile(segPath, prefetchedBody);
    expect((manager.memoryCache?.get(ownerKey) as any).segmentPaths).toEqual(
      []
    );

    const res = mockResponse();
    await (manager as any).addSegmentHandler(SEGMENT_URL, segPath, {}, res);
    await waitForResponse(res);

    expect(res.calls[0]?.code).toBe(200);
    const owner = manager.memoryCache?.get(ownerKey) as any;
    expect(owner.segmentPaths).toEqual([segPath]);
    expect(owner.bytes).toBe(
      bytesBeforeSegment + Buffer.byteLength(prefetchedBody, 'base64')
    );

    // boundary: a genuine repeat request afterward must not double-count.
    const repeatRes = mockResponse();
    await (manager as any).addSegmentHandler(
      SEGMENT_URL,
      segPath,
      {},
      repeatRes
    );
    await waitForResponse(repeatRes);
    const ownerAfterRepeat = manager.memoryCache?.get(ownerKey) as any;
    expect(ownerAfterRepeat.segmentPaths).toEqual([segPath]);
    expect(ownerAfterRepeat.bytes).toBe(owner.bytes);

    // consequence check: the now-registered segment is no longer an
    // untracked leak — removing the owner cleans it up.
    await manager.removeCachedVideo(PLAYLIST_URL);
    expect(BlobUtilMock.__hasFile(segPath)).toBe(false);
  });
});
