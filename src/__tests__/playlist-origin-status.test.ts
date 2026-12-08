/**
 * UC-OriginErrorRejection INV-01, playlist side: only a 2xx origin response is
 * ever stored as a playlist, by the proxy handler or by prefetch.
 */
import { CacheManager, CACHE_STATUS_EVENT } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import { tempCachePathFor } from '../Libs/fileSystem';
import { recordEvents, resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const PORT = 51234;
const PLAYLIST_URL = 'https://cdn.example.com/videos/stream/index.m3u8';
const OTHER_PLAYLIST_URL = 'https://cdn.example.com/videos/stream/high.m3u8';
const SEGMENT_URL = 'https://cdn.example.com/videos/stream/seg0.ts';
const ERROR_PAGE = '<html>\n<body>Access denied</body>\n</html>';
const PLAYLIST = ['#EXTM3U', '#EXTINF:10.0,', 'seg0.ts', '#EXT-X-ENDLIST'].join(
  '\n'
);

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64');

function mockResponse() {
  const calls: Array<{ method: string; code: number; body: string }> = [];
  return {
    requestId: 'test-request',
    closed: false,
    send(code: number, _type: string, body: string) {
      this.closed = true;
      calls.push({ method: 'send', code, body });
    },
    sendRaw(code: number, _type: string, body: string) {
      this.closed = true;
      calls.push({ method: 'sendRaw', code, body });
    },
    calls,
  };
}

async function newReadyManager(name: string) {
  const manager = new CacheManager(name, true);
  manager.enableMemoryCache(new FreePolicy());
  await manager.enableBridgeServer(PORT);
  return manager;
}

const filePathOf = (manager: CacheManager, url: string) =>
  CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);

async function requestPlaylist(
  manager: CacheManager,
  url: string,
  origin: { status: number; body: string }
) {
  BlobUtilMock.__setFetchResponse({
    status: origin.status,
    data: b64(origin.body),
    headers: {},
  });
  const res = mockResponse();
  await (manager as any).addPlaylistHandler(
    url,
    filePathOf(manager, url),
    {},
    res
  );
  return res;
}

async function requestSegment(manager: CacheManager, url: string) {
  const res = mockResponse();
  await (manager as any).addSegmentHandler(
    url,
    filePathOf(manager, url),
    {},
    res
  );
  for (let i = 0; i < 25 && res.calls.length === 0; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return res;
}

describe('playlist handler: non-2xx origin response', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  it.each([199, 300, 304, 403, 404, 500, 502, 504])(
    'status %i with no cached copy: the client gets that status and nothing is stored',
    async (status) => {
      const manager = await newReadyManager(`playlist-status-${status}`);
      const filePath = filePathOf(manager, PLAYLIST_URL);
      const statusEvents = recordEvents(CACHE_STATUS_EVENT);

      const res = await requestPlaylist(manager, PLAYLIST_URL, {
        status,
        body: ERROR_PAGE,
      });

      expect(res.calls).toEqual([
        { method: 'send', code: status, body: 'ORIGIN_ERROR' },
      ]);
      expect(BlobUtilMock.__hasFile(filePath)).toBe(false);
      expect(BlobUtilMock.__hasFile(tempCachePathFor(filePath))).toBe(false);
      expect(
        manager.memoryCache?.has(CacheKeyPolicy.keyFor(PLAYLIST_URL))
      ).toBe(false);
      expect(statusEvents.events).toEqual([
        { key: CacheKeyPolicy.keyFor(PLAYLIST_URL), status: 'MISS' },
      ]);
      statusEvents.stop();
    }
  );

  it('keeps the good cached copy and serves it', async () => {
    const manager = await newReadyManager('playlist-status-keeps-copy');
    const filePath = filePathOf(manager, PLAYLIST_URL);
    const good = await requestPlaylist(manager, PLAYLIST_URL, {
      status: 200,
      body: PLAYLIST,
    });
    const statusEvents = recordEvents(CACHE_STATUS_EVENT);

    const res = await requestPlaylist(manager, PLAYLIST_URL, {
      status: 403,
      body: ERROR_PAGE,
    });

    expect(res.calls).toEqual([
      { method: 'sendRaw', code: 200, body: good.calls[0]?.body },
    ]);
    expect(BlobUtilMock.__getFile(filePath)).toBe(PLAYLIST);
    expect(statusEvents.events).toEqual([
      { key: CacheKeyPolicy.keyFor(PLAYLIST_URL), status: 'STALE-FALLBACK' },
    ]);
    statusEvents.stop();
  });

  it.each([200, 206, 299])('status %i is still stored', async (status) => {
    const manager = await newReadyManager(`playlist-status-ok-${status}`);

    const res = await requestPlaylist(manager, PLAYLIST_URL, {
      status,
      body: PLAYLIST,
    });

    expect(res.calls[0]?.code).toBe(status);
    expect(BlobUtilMock.__getFile(filePathOf(manager, PLAYLIST_URL))).toBe(
      PLAYLIST
    );
  });

  it('a playlist that was not served does not take segments from the one that was', async () => {
    const manager = await newReadyManager('playlist-status-owner');
    await requestPlaylist(manager, PLAYLIST_URL, {
      status: 200,
      body: PLAYLIST,
    });
    await requestPlaylist(manager, OTHER_PLAYLIST_URL, {
      status: 404,
      body: ERROR_PAGE,
    });
    BlobUtilMock.__setFetchResponse({
      data: 'segment',
      headers: { 'Content-Length': String('segment'.length) },
    });

    const res = await requestSegment(manager, SEGMENT_URL);

    expect(res.calls[0]?.code).toBe(200);
    const owner = manager.memoryCache?.get(
      CacheKeyPolicy.keyFor(PLAYLIST_URL)
    ) as any;
    expect(owner.segmentPaths).toEqual([filePathOf(manager, SEGMENT_URL)]);
  });
});

describe('prefetch: non-2xx origin response', () => {
  beforeEach(() => {
    resetTestHarness();
  });

  const MASTER = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=100000',
    'high.m3u8',
  ].join('\n');

  const scriptOrigin = (
    routes: Record<string, { status: number; body: string }>
  ) => {
    const fetched: string[] = [];
    BlobUtilMock.__setFetchResponse(({ url }: { url: string }) => {
      fetched.push(url);
      const route = routes[url] ?? { status: 404, body: ERROR_PAGE };
      // playlists are read in memory as base64; everything else lands on disk
      const inMemory = url.endsWith('.m3u8');
      return {
        status: route.status,
        data: inMemory ? b64(route.body) : route.body,
        headers: { 'Content-Length': String(route.body.length) },
      };
    });
    return fetched;
  };

  const prefetch = (manager: CacheManager) =>
    (manager as any)._preCache.prefetchWindow.prefetchHlsAsset(PLAYLIST_URL, 3);

  it('playlist: nothing stored, no line of the error page is fetched', async () => {
    const manager = await newReadyManager('prefetch-status-playlist');
    const fetched = scriptOrigin({
      [PLAYLIST_URL]: { status: 403, body: ERROR_PAGE },
    });

    const result = await prefetch(manager);

    expect(result.status).toBe('cancelled');
    expect(fetched).toEqual([PLAYLIST_URL]);
    expect(BlobUtilMock.__hasFile(filePathOf(manager, PLAYLIST_URL))).toBe(
      false
    );
    expect(manager.memoryCache?.has(CacheKeyPolicy.keyFor(PLAYLIST_URL))).toBe(
      false
    );
  });

  it('playlist: a good cached copy is not overwritten', async () => {
    const manager = await newReadyManager('prefetch-status-keeps-copy');
    await requestPlaylist(manager, PLAYLIST_URL, {
      status: 200,
      body: PLAYLIST,
    });
    scriptOrigin({ [PLAYLIST_URL]: { status: 502, body: ERROR_PAGE } });

    await prefetch(manager);

    expect(BlobUtilMock.__getFile(filePathOf(manager, PLAYLIST_URL))).toBe(
      PLAYLIST
    );
  });

  it('variant playlist: its error page is not read as a segment list', async () => {
    const manager = await newReadyManager('prefetch-status-variant');
    const fetched = scriptOrigin({
      [PLAYLIST_URL]: { status: 200, body: MASTER },
      [OTHER_PLAYLIST_URL]: { status: 404, body: ERROR_PAGE },
    });

    const result = await prefetch(manager);

    expect(result.status).toBe('cancelled');
    expect(fetched).toEqual([PLAYLIST_URL, OTHER_PLAYLIST_URL]);
  });

  it('segment: the error body is not stored', async () => {
    const manager = await newReadyManager('prefetch-status-segment');
    scriptOrigin({
      [PLAYLIST_URL]: { status: 200, body: PLAYLIST },
      [SEGMENT_URL]: { status: 403, body: ERROR_PAGE },
    });

    const result = await prefetch(manager);

    const segmentPath = filePathOf(manager, SEGMENT_URL);
    expect(result).toMatchObject({ status: 'cancelled', segmentsIngested: 0 });
    expect(BlobUtilMock.__hasFile(segmentPath)).toBe(false);
    expect(BlobUtilMock.__hasFile(tempCachePathFor(segmentPath))).toBe(false);
  });

  it('media file through the standalone ingestor: the error body is not stored', async () => {
    const mediaUrl = 'https://cdn.example.com/videos/clip.mp4';
    const manager = await newReadyManager('prefetch-status-media');
    scriptOrigin({ [mediaUrl]: { status: 403, body: ERROR_PAGE } });
    const { PrefetchWindow } = require('../Provider/PrefetchWindow');
    const window = new PrefetchWindow((manager as any)._sessionTask);

    await window.mediaIngestor(mediaUrl).catch(() => {});

    expect(BlobUtilMock.__hasFile(filePathOf(manager, mediaUrl))).toBe(false);
  });
});
