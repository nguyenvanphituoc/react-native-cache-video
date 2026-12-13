/** core-config — REQ-27 cache.protect. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';
import { PORT, newManager, rejection } from '../__mock__/core-config-helpers';

const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

describe('REQ-27: cache.protect', () => {
  it('27.1 a list of keys reaches the core when the index runs', async () => {
    const manager = newManager();
    await manager.configure({
      cache: { maxVideos: 2, protect: ['react-native-cache-video-a.m3u8'] },
    });
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration().protected).toEqual([
      'react-native-cache-video-a.m3u8',
    ]);
    expect(mock.__contractViolations).toEqual([]);
    manager.disableBridgeServer();
  });

  it.each([
    ['not a list', { cache: { protect: 'a' } }],
    ['an object', { cache: { protect: { a: 1 } } }],
    ['null', { cache: { protect: null } }],
    ['a number in the list', { cache: { protect: ['a', 1] } }],
    ['an empty key', { cache: { protect: [''] } }],
    [
      '100,000 keys',
      {
        cache: { protect: Array.from({ length: 100_000 }, (_, n) => `k${n}`) },
      },
    ],
  ])('27.3 %s is refused, naming cache.protect', async (_name, config) => {
    const manager = newManager();

    const error = await rejection(manager.configure(config as any));

    expect(error.code).toBe('CONFIG_INVALID');
    expect(error.field).toBe('cache.protect');
    expect(mock.rustEvictionProtect).not.toHaveBeenCalled();
  });

  it('27.3 10,000 keys, the limit, is accepted', async () => {
    const manager = newManager();
    await manager.configure({
      cache: { protect: Array.from({ length: 10_000 }, (_, n) => `k${n}`) },
    });
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration().protected).toHaveLength(10_000);
    manager.disableBridgeServer();
  });

  it('27.4 a second configure with another list puts it in force at once', async () => {
    const manager = newManager();
    await manager.configure({ cache: { protect: ['a'] } });
    await manager.enableBridgeServer(PORT);
    expect(mock.__rustConfiguration().protected).toEqual(['a']);

    await manager.configure({ cache: { protect: ['b', 'c'] } });
    expect(mock.__rustConfiguration().protected).toEqual(['b', 'c']);

    // no list at all is an empty list: nothing stays protected
    await manager.configure({});
    expect(mock.__rustConfiguration().protected).toEqual([]);
    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    manager.disableBridgeServer();
  });

  it('27.4 the list is sent again after a restart of the core', async () => {
    const manager = newManager();
    await manager.configure({ cache: { protect: ['a'] } });
    await manager.enableBridgeServer(PORT);
    manager.disableBridgeServer();
    expect(mock.__rustConfiguration().protected).toEqual(['a']);

    await manager.enableBridgeServer(PORT);

    expect(mock.rustEvictionProtect).toHaveBeenCalledTimes(2);
    expect(mock.__rustConfiguration().protected).toEqual(['a']);
    manager.disableBridgeServer();
  });

  it('27.3 the core refuses the list: its error and field reach the developer', async () => {
    const manager = newManager();
    await manager.configure({});
    await manager.enableBridgeServer(PORT);
    mock.rustEvictionProtect.mockImplementationOnce(() =>
      Promise.resolve(
        JSON.stringify({
          code: -7,
          error: 'bad-config',
          field: 'cache.protect',
        })
      )
    );

    const error = await rejection(
      manager.configure({ cache: { protect: ['a'] } })
    );

    expect(error.code).toBe('CORE_REFUSED');
    expect(error.field).toBe('cache.protect');
    manager.disableBridgeServer();
  });
});
