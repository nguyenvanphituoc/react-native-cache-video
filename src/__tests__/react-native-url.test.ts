/**
 * Pre-caching under React Native's own global `URL`.
 *
 * That `URL` appends `/` to `href`. Node and Expo do not, so no other test can
 * see it. The library has to build addresses with its own `URL` (src/Utils/url).
 */
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { CacheManager } from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import { cacheKey } from '../Utils/util';
import { resetTestHarness } from '../__mock__/harness';
import BlobUtilMock from '../__mock__/react-native-blob-util';

const MP4_URL = 'https://cdn.example.com/videos/a.mp4';
const QUERY_URL = 'https://cdn.example.com/videos/b.mp4?quality=hd';
const PLAYLIST_URL = 'https://cdn.example.com/stream/index.m3u8';
const SEGMENT_URL = 'https://cdn.example.com/stream/seg0.ts';
const PLAYLIST = '#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n#EXT-X-ENDLIST\n';

// preCacheForList returns before its queue has drained
const until = async (done: () => boolean) => {
  for (let tries = 0; tries < 100 && !done(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

describe("pre-caching with React Native's global URL", () => {
  const globals = globalThis as any;
  const environmentURL = globals.URL;
  let manager: CacheManager;
  let requested: string[];

  beforeAll(() => {
    globals.URL = require('react-native/Libraries/Blob/URL').URL;
  });

  afterAll(() => {
    globals.URL = environmentURL;
  });

  beforeEach(() => {
    resetTestHarness();
    manager = new CacheManager('react-native-url-test', false);
    manager.enableMemoryCache(new FreePolicy());
    requested = [];
    BlobUtilMock.__setFetchResponse((request: any) => {
      requested.push(request.url);
      return request.url === PLAYLIST_URL
        ? { data: Buffer.from(PLAYLIST).toString('base64') }
        : { data: 'abc', headers: { 'Content-Length': '3' } };
    });
  });

  const expectCached = (url: string) => {
    const path = cacheKey(url, manager.cacheFolder, KEY_PREFIX);
    expect(manager.getCachedFile(url)).toBe(path);
    expect(BlobUtilMock.__hasFile(path)).toBe(true);
  };

  it.each([MP4_URL, QUERY_URL])(
    'preCacheFor requests %s unchanged and finds it afterwards',
    async (url) => {
      await manager.preCacheFor(url);

      expect(requested).toEqual([url]);
      expectCached(url);
    }
  );

  it('preCacheForList does the same for a video file', async () => {
    await manager.preCacheForList([MP4_URL]);
    await until(() => manager.getCachedFile(MP4_URL) !== undefined);

    expect(requested).toEqual([MP4_URL]);
    expectCached(MP4_URL);
  });

  it('preCacheForList still reads a playlist as HLS', async () => {
    await manager.preCacheForList([PLAYLIST_URL]);
    await until(() => requested.length >= 2);

    // the playlist, then the segment it names — not one video file download
    expect(requested).toEqual([PLAYLIST_URL, SEGMENT_URL]);
  });
});
