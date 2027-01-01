/**
 * Addresses under React Native's own global `URL`.
 *
 * That `URL` appends `/` to `href`. Node and Expo do not, so no other test can
 * see it. The library has to build addresses with its own `URL` (src/Utils/url).
 */
import { CacheManager, __resetServerStateForTests } from '../ProxyCacheManager';
import { URL as LibraryURL } from '../Utils/url';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';

const PORT = 50341;
const MP4_URL = 'https://cdn.example.com/videos/a.mp4';
const QUERY_URL = 'https://cdn.example.com/videos/b.mp4?quality=hd';
const PLAYLIST_URL = 'https://cdn.example.com/stream/index.m3u8';

describe("addresses with React Native's global URL", () => {
  const globals = globalThis as any;
  const environmentURL = globals.URL;
  let manager: CacheManager;

  beforeAll(() => {
    globals.URL = require('react-native/Libraries/Blob/URL').URL;
  });

  afterAll(() => {
    globals.URL = environmentURL;
  });

  beforeEach(async () => {
    resetTestHarness();
    __resetServerStateForTests();
    NativeProxyMock.__enableRustIndex();
    manager = new CacheManager();
    await manager.enableBridgeServer(PORT);
  });

  afterEach(() => manager.disableBridgeServer());

  it.each([MP4_URL, QUERY_URL, PLAYLIST_URL])(
    'gives the core %s unchanged, to fetch and to play',
    async (url) => {
      await manager.preCacheFor(url);
      const proxied = new LibraryURL(manager.reverseProxyURL(url));

      expect(NativeProxyMock.rustPrefetchAdd).toHaveBeenCalledWith(
        JSON.stringify([url])
      );
      expect(proxied.pathname).toBe(new LibraryURL(url).pathname);
      expect(proxied.searchParams.get('__hls_origin_url')).toBe(url);
    }
  );
});
