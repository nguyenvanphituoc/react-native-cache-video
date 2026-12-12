/**
 * One configuration object (cache, prefetch, keyRules, logging, clear), checked
 * with hand-written guards at `configure`; a wrong value is refused with an
 * error that names the field (REQ-19).
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const PORT = 50323;

const newManager = () => new CacheManager('core-config-test', true);

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

const RULES = [
  { rule: 'dropParams', params: ['token', 'sig'] },
  { rule: 'keepHost', hosts: ['cdn.example.com'] },
  { rule: 'replacePathPart', pattern: 'v*', with: 'v' },
];

describe('REQ-19: the configuration object', () => {
  it('19.1 a full config: each section reaches the core', async () => {
    const manager = newManager();
    const config = {
      cache: {
        maxBytes: 5_000_000,
        chooseVictims: () => [],
        onAccessBatch: () => {},
      },
      prefetch: { window: 5, concurrency: 2, runInBackground: false },
      keyRules: RULES as any,
      logging: {
        level: 'info' as const,
        ringSize: 500,
        evictionTimeoutMs: 1500,
        onLog: () => {},
      },
      clear: { onStart: true },
    };
    await manager.configure(config);
    // key rules and the log are the core's own: they are sent at once
    expect(mock.__rustConfiguration().keyRules).toEqual(RULES);
    expect(mock.__rustConfiguration().log).toEqual({
      level: 'info',
      ringSize: 500,
    });

    await manager.enableBridgeServer(PORT);

    expect(mock.rustIndexStart).toHaveBeenCalledWith(
      manager.cacheFolder,
      2,
      5_000_000,
      true
    );
    expect(mock.rustIndexClear).toHaveBeenCalledTimes(1);
    expect(mock.__rustConfiguration()).toMatchObject({
      prefetch: { window: 5, concurrency: 2, background: false },
      evictionTimeoutMs: 1500,
      log: { level: 'info', ringSize: 500 },
    });
    expect(mock.__contractViolations).toEqual([]);
    manager.disableBridgeServer();
  });

  it('19.1 maxVideos picks the count policy', async () => {
    const manager = newManager();
    await manager.configure({ cache: { maxVideos: 7 } });
    await manager.enableBridgeServer(PORT);

    expect(mock.rustIndexStart).toHaveBeenCalledWith(
      manager.cacheFolder,
      1,
      7,
      true
    );
    // no policy function: the core's built-in policy decides at once
    expect(mock.rustEvictionStart).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it('19.2 an empty object takes the documented defaults', async () => {
    const manager = newManager();
    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration()).toMatchObject({
      log: { level: 'off', ringSize: 256 },
      keyRules: [],
      prefetch: { window: 3, concurrency: 1, background: true },
    });
    expect(mock.rustIndexStart).toHaveBeenCalledWith(
      manager.cacheFolder,
      0,
      1,
      true
    );
    expect(mock.rustIndexClear).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it('19.2 one section only: the others keep their defaults', async () => {
    const manager = newManager();
    await manager.configure({ prefetch: { window: 10 } });
    await manager.enableBridgeServer(PORT);

    expect(mock.__rustConfiguration()).toMatchObject({
      log: { level: 'off', ringSize: 256 },
      prefetch: { window: 10, concurrency: 1, background: true },
    });
    manager.disableBridgeServer();
  });

  it.each([
    ['cache.maxBytes', { cache: { maxBytes: 1 } }],
    ['cache.maxBytes', { cache: { maxBytes: Number.MAX_SAFE_INTEGER } }],
    ['cache.maxVideos', { cache: { maxVideos: 1 } }],
    ['prefetch.window', { prefetch: { window: 0 } }],
    ['prefetch.window', { prefetch: { window: 1000 } }],
    ['prefetch.concurrency', { prefetch: { concurrency: 1 } }],
    ['prefetch.concurrency', { prefetch: { concurrency: 16 } }],
    ['logging.ringSize', { logging: { ringSize: 1 } }],
    ['logging.ringSize', { logging: { ringSize: 10000 } }],
    ['logging.evictionTimeoutMs', { logging: { evictionTimeoutMs: 1 } }],
    ['logging.evictionTimeoutMs', { logging: { evictionTimeoutMs: 60000 } }],
    ['logging.level', { logging: { level: 'debug' } }],
    ['logging.level', { logging: { level: 'off' } }],
  ])(
    '19.2 %s at a limit is accepted by the guards and the core',
    async (_f, config) => {
      const manager = newManager();
      await manager.configure(config as any);
      await manager.enableBridgeServer(PORT);
      expect(manager.serverState.status).toBe('ready');
      manager.disableBridgeServer();
    }
  );

  it.each([
    ['cache.maxBytes', { cache: { maxBytes: '100' } }],
    ['cache.maxBytes', { cache: { maxBytes: -1 } }],
    ['cache.maxBytes', { cache: { maxBytes: 0 } }],
    ['cache.maxBytes', { cache: { maxBytes: 1.5 } }],
    ['cache.maxBytes', { cache: { maxBytes: NaN } }],
    ['cache.maxVideos', { cache: { maxVideos: -3 } }],
    ['cache.maxVideos', { cache: { maxBytes: 10, maxVideos: 2 } }],
    ['cache.chooseVictims', { cache: { chooseVictims: 'pick' } }],
    ['cache.onAccessBatch', { cache: { onAccessBatch: 1 } }],
    ['cache.extra', { cache: { extra: true } }],
    ['cache', { cache: null }],
    ['cache', { cache: 5 }],
    ['prefetch.window', { prefetch: { window: 1001 } }],
    ['prefetch.window', { prefetch: { window: '3' } }],
    ['prefetch.concurrency', { prefetch: { concurrency: 0 } }],
    ['prefetch.concurrency', { prefetch: { concurrency: 17 } }],
    ['prefetch.runInBackground', { prefetch: { runInBackground: 'yes' } }],
    ['prefetch', { prefetch: null }],
    ['keyRules', { keyRules: null }],
    ['keyRules', { keyRules: {} }],
    ['keyRules[0]', { keyRules: [5] }],
    ['keyRules[0].rule', { keyRules: [{ rule: 'regex' }] }],
    ['keyRules[0].params', { keyRules: [{ rule: 'dropParams' }] }],
    [
      'keyRules[1].params',
      { keyRules: [RULES[0], { rule: 'keepParams', params: [3] }] },
    ],
    ['keyRules[0].hosts', { keyRules: [{ rule: 'keepHost' }] }],
    [
      'keyRules[0].pattern',
      { keyRules: [{ rule: 'replacePathPart', with: 'x' }] },
    ],
    [
      'keyRules[0].with',
      { keyRules: [{ rule: 'replacePathPart', pattern: 'a', with: 1 }] },
    ],
    ['keyRules[0].extra', { keyRules: [{ rule: 'dropHost', extra: 1 }] }],
    ['logging.level', { logging: { level: 'verbose' } }],
    ['logging.ringSize', { logging: { ringSize: 0 } }],
    ['logging.ringSize', { logging: { ringSize: 10001 } }],
    ['logging.evictionTimeoutMs', { logging: { evictionTimeoutMs: 0 } }],
    ['logging.evictionTimeoutMs', { logging: { evictionTimeoutMs: 60001 } }],
    ['logging.evictionTimeoutMs', { logging: { evictionTimeoutMs: '2000' } }],
    ['logging.onLog', { logging: { onLog: 'console' } }],
    ['logging', { logging: null }],
    ['clear.onStart', { clear: { onStart: 1 } }],
    ['clear', { clear: null }],
    ['cache2', { cache2: {} }],
    ['config', null],
    ['config', 'full'],
    ['config', []],
  ])(
    '19.3 %s is refused with a config error that names it',
    async (field, config) => {
      const manager = newManager();

      const error = await rejection(manager.configure(config as any));

      expect(error.code).toBe('CONFIG_INVALID');
      expect(error.field).toBe(field);
      expect(error.message).toContain(field);
      // nothing reached the core
      expect(mock.rustInit).not.toHaveBeenCalled();
      expect(mock.rustLogConfigure).not.toHaveBeenCalled();
      expect(mock.rustKeyRules).not.toHaveBeenCalled();
    }
  );

  it('19.4 a changed limit reaches the core without a restart', async () => {
    const manager = newManager();
    await manager.configure({ cache: { maxVideos: 4 } });
    await manager.enableBridgeServer(PORT);
    expect(mock.__rustIndex().capacity).toBe(4);

    await manager.configure({
      cache: { maxVideos: 9 },
      prefetch: { window: 6 },
      logging: { level: 'warn', ringSize: 64 },
    });

    expect(mock.__rustIndex().capacity).toBe(9);
    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
    expect(mock.__rustConfiguration()).toMatchObject({
      prefetch: { window: 6 },
      log: { level: 'warn', ringSize: 64 },
    });
    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    manager.disableBridgeServer();
  });

  it('19.4 the prefetch settings are sent again after a restart of the core', async () => {
    const manager = newManager();
    await manager.configure({ prefetch: { window: 8, concurrency: 3 } });
    await manager.enableBridgeServer(PORT);
    manager.disableBridgeServer();
    await manager.enableBridgeServer(PORT);
    // the mock, as the core, forgets them at each serve
    await new Promise((resolve) => setImmediate(resolve));

    expect(mock.rustServe).toHaveBeenCalledTimes(2);
    expect(mock.__rustConfiguration().prefetch).toEqual({
      window: 8,
      concurrency: 3,
      background: true,
    });
    manager.disableBridgeServer();
  });

  it('19.5 the core refuses a value the guards allowed: its error and field reach the developer', async () => {
    mock.__setRustKeyRulesRefusal('keyRules[0].pattern');
    const manager = newManager();

    const error = await rejection(
      manager.configure({
        keyRules: [{ rule: 'replacePathPart', pattern: 'a(b', with: 'x' }],
      })
    );

    expect(error.code).toBe('CORE_REFUSED');
    expect(error.field).toBe('keyRules[0].pattern');
    expect(error.message).toContain('keyRules[0].pattern');
  });

  it('19.5 a refusal of the running core leaves the configuration in force as it was', async () => {
    const manager = newManager();
    await manager.configure({ cache: { maxVideos: 4 } });
    await manager.enableBridgeServer(PORT);
    mock.__setRustKeyRulesRefusal('keyRules[0].params');

    const error = await rejection(
      manager.configure({
        cache: { maxVideos: 9 },
        keyRules: [{ rule: 'dropParams', params: ['x'] }],
      })
    );

    expect(error.field).toBe('keyRules[0].params');
    expect(mock.__rustIndex().capacity).toBe(4);
    manager.disableBridgeServer();
  });

  it('19.5 the core refuses the prefetch window at a start: the start fails with that field', async () => {
    mock.rustPrefetchConfigure.mockImplementationOnce(() =>
      Promise.resolve(
        JSON.stringify({
          code: -7,
          error: 'bad-config',
          field: 'prefetchWindow',
        })
      )
    );
    const manager = newManager();
    await manager.configure({});

    const error = await rejection(manager.enableBridgeServer(PORT));

    expect(error.code).toBe('CORE_REFUSED');
    expect(error.field).toBe('prefetchWindow');
    expect(manager.serverState.status).toBe('failed');
    expect(mock.start).not.toHaveBeenCalled();
  });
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
