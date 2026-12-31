/** core-only — REQ-23: no video byte and no download passes through JavaScript. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';
import { CacheManager } from '../index';
import { __resetServerStateForTests } from '../ProxyCacheManager';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';

const mock = NativeProxyMock as any;
const added = () =>
  mock.rustPrefetchAdd.mock.calls.map((call: [string]) => JSON.parse(call[0]));
const PORT = 50123;
const PLAYLIST = 'https://cdn.example.com/v/master.m3u8';
const MP4 = 'https://cdn.example.com/v/clip.mp4';
const OTHER = 'https://cdn.example.com/v/other.mp4';

// long enough for a JavaScript download, had one been started, to be asked for
async function settle() {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function expectNoJsDownload() {
  expect(mock.downloadToFile).not.toHaveBeenCalled();
  expect(mock.respond).not.toHaveBeenCalled();
  expect(mock.start).not.toHaveBeenCalled();
}

let manager: CacheManager;

beforeEach(async () => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
  manager = new CacheManager('react-native-cache-video', true);
  await manager.configure({});
  await manager.enableBridgeServer(PORT);
});

afterEach(() => manager.disableBridgeServer());

describe('REQ-23: the core does every download', () => {
  it('23.1 playback, prefetch, a list and an uncached MP4: downloadToFile, respond and start are never called', async () => {
    expect(await manager.playableUrlFor(PLAYLIST)).toContain(
      `127.0.0.1:${PORT}`
    );
    manager.setActiveWindow([PLAYLIST, MP4], 0);
    await manager.preCacheForList([PLAYLIST, OTHER]);
    // not cached yet: the player gets the origin while the core fetches it
    expect(await manager.playableUrlFor(MP4)).toBe(MP4);
    await settle();

    expect(mock.rustPrefetchWindow).toHaveBeenLastCalledWith(
      JSON.stringify([PLAYLIST, MP4])
    );
    expect(added()).toEqual([[PLAYLIST, OTHER], [MP4]]);
    expectNoJsDownload();
  });

  it('23.2 an empty list and a list with duplicates: the core gets each address once', async () => {
    await manager.preCacheForList([]);
    await settle();
    expect(mock.rustPrefetchAdd).not.toHaveBeenCalled();

    await manager.preCacheForList([MP4, OTHER, MP4, OTHER]);
    await settle();

    expect(added()).toEqual([[MP4, OTHER]]);
    expectNoJsDownload();
  });

  it('23.3 undefined and a number given to pre-cache are ignored, with no native download call', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await manager.preCacheFor(undefined as any);
    await manager.preCacheFor(42 as any);
    await manager.preCacheForList([undefined, 42] as any);
    await manager.preCacheForList(undefined as any);
    await settle();

    expect(mock.rustPrefetchAdd).not.toHaveBeenCalled();
    expect(mock.rustPrefetchWindow).not.toHaveBeenCalled();
    expectNoJsDownload();
  });

  it('23.4 background then foreground during a pre-cache: still no JavaScript download', async () => {
    manager.setActiveWindow([MP4], 0);
    await settle();
    manager.reportAppState('background');
    manager.disableBridgeServer('backgrounded');

    await manager.preCacheForList([OTHER]);
    await settle();
    expect(mock.rustPrefetchAdd).not.toHaveBeenCalled();
    expectNoJsDownload();

    manager.reportAppState('active');
    await manager.enableBridgeServer(PORT);
    await settle();

    // the new server is told both: the window, and what waited for it
    expect(mock.rustPrefetchWindow.mock.calls).toEqual([
      [JSON.stringify([MP4])],
      [JSON.stringify([MP4])],
    ]);
    expect(added()).toEqual([[OTHER]]);
    expectNoJsDownload();
  });

  it('23.5 the core refuses the prefetch: no JavaScript fallback download', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    mock.__setRustPrefetchRefused();

    await manager.preCacheForList([MP4]);
    await manager.preCacheFor(OTHER);
    manager.setActiveWindow([MP4], 0);
    await settle();

    expect(added()).toEqual([[MP4], [OTHER]]);
    expect(mock.rustPrefetchWindow).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('the core did not take the prefetch')
    );
    expectNoJsDownload();
  });
});
