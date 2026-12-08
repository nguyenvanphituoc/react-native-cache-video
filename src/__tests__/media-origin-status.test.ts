/**
 * Non-2xx origin responses on the mp4 prefetch path
 * (`PreCacheProvider.prepareSourceMedia`).
 *
 * A download resolves for any HTTP status, and an error page usually carries a
 * Content-Length that matches its own size, so the size check alone calls it
 * verified. Only a 2xx body may be promoted to the final path and registered.
 */
import { tempCachePathFor } from '../Libs/fileSystem';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { CACHE_ENTRY_DISCARDED_EVENT } from '../Provider/PreCacheProvider';
import { CacheManager } from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import { cacheKey } from '../Utils/util';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const ORIGIN_URL = 'https://cdn.example.com/videos/big-buck-bunny.mp4';
const GOOD_BODY = 'the-good-video-bytes';
const ERROR_BODY = '<Error><Code>AccessDenied</Code></Error>';

// what an origin really sends: the Content-Length matches the error page
const errorResponse = (status: number) => ({
  status,
  data: ERROR_BODY,
  headers: { 'Content-Length': String(ERROR_BODY.length) },
});

describe('mp4 prefetch: a non-2xx origin response is discarded', () => {
  let manager: CacheManager;
  let finalPath: string;
  let tempPath: string;

  const errorCachingListOf = (fromManager: CacheManager) =>
    (fromManager as any)._preCache.errorCachingList as {
      [key in string]?: string;
    };

  beforeEach(() => {
    resetTestHarness();
    manager = new CacheManager('media-origin-status-test', false);
    manager.enableMemoryCache(new FreePolicy());
    finalPath = cacheKey(ORIGIN_URL, manager.cacheFolder, KEY_PREFIX);
    tempPath = tempCachePathFor(finalPath);
  });

  it.each([199, 300, 304, 403, 404, 500, 502])(
    'status %i → temp deleted, nothing promoted or registered, discard signalled',
    async (status) => {
      const discarded = recordEvents(CACHE_ENTRY_DISCARDED_EVENT);
      BlobUtilMock.__setFetchResponse(errorResponse(status));

      await expect(manager.preCacheFor(ORIGIN_URL)).resolves.toBe(ORIGIN_URL);

      expect(BlobUtilMock.__hasFile(finalPath)).toBe(false);
      expect(BlobUtilMock.__hasFile(tempPath)).toBe(false);
      expect(manager.getCachedFile(ORIGIN_URL)).toBeUndefined();
      expect(manager.contain(ORIGIN_URL)).toBe(false);
      expect(errorCachingListOf(manager)[ORIGIN_URL]).toBe(finalPath);
      expect(discarded.events).toEqual([
        { key: ORIGIN_URL, reason: 'ORIGIN_STATUS_REJECTED' },
      ]);
      discarded.stop();
    }
  );

  it('a good copy and its registration survive a later error response', async () => {
    BlobUtilMock.__setFetchResponse({
      data: GOOD_BODY,
      headers: { 'Content-Length': String(GOOD_BODY.length) },
    });
    await manager.preCacheFor(ORIGIN_URL);
    expect(manager.getCachedFile(ORIGIN_URL)).toBe(finalPath);

    BlobUtilMock.__setFetchResponse(errorResponse(403));
    await manager.preCacheFor(ORIGIN_URL);

    expect(BlobUtilMock.__getFile(finalPath)).toBe(GOOD_BODY);
    expect(BlobUtilMock.__hasFile(tempPath)).toBe(false);
    expect(manager.getCachedFile(ORIGIN_URL)).toBe(finalPath);
  });

  it('an error page without Content-Length reports the status, not the missing header', async () => {
    const discarded = recordEvents(CACHE_ENTRY_DISCARDED_EVENT);
    BlobUtilMock.__setFetchResponse({
      status: 404,
      data: ERROR_BODY,
      headers: {},
    });

    await manager.preCacheFor(ORIGIN_URL);

    expect(discarded.events).toEqual([
      { key: ORIGIN_URL, reason: 'ORIGIN_STATUS_REJECTED' },
    ]);
    discarded.stop();
  });

  it('the sliding-window prefetch queue takes the same rule', async () => {
    const discarded = recordEvents(CACHE_ENTRY_DISCARDED_EVENT);
    BlobUtilMock.__setFetchResponse(errorResponse(403));

    await (manager as any)._preCache.prefetchWindow.mediaIngestor(ORIGIN_URL);

    expect(BlobUtilMock.__hasFile(finalPath)).toBe(false);
    expect(manager.getCachedFile(ORIGIN_URL)).toBeUndefined();
    expect(discarded.events).toEqual([
      { key: ORIGIN_URL, reason: 'ORIGIN_STATUS_REJECTED' },
    ]);
    discarded.stop();
  });

  it.each([200, 299])('status %i is still promoted', async (status) => {
    BlobUtilMock.__setFetchResponse({
      status,
      data: GOOD_BODY,
      headers: { 'Content-Length': String(GOOD_BODY.length) },
    });

    await manager.preCacheFor(ORIGIN_URL);

    expect(BlobUtilMock.__getFile(finalPath)).toBe(GOOD_BODY);
    expect(manager.getCachedFile(ORIGIN_URL)).toBe(finalPath);
  });
});
