/** core-bridge — REQ-21 typed calls. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';
import {
  newManager,
  rejection,
  started,
} from '../__mock__/core-bridge-helpers';

const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['Date', 'setImmediate', 'nextTick'] });
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('REQ-21: typed calls', () => {
  const FILE = 'react-native-cache-video-aaa.m3u8';

  async function withIndexed() {
    const manager = await started({ cache: { maxVideos: 5 } });
    // one video in the mock's index
    const blob = require('../__mock__/react-native-blob-util');
    blob.__seedFile(manager.cacheFolder + FILE, 'x'.repeat(10));
    return manager;
  }

  it('21.1 explainKey, dump, status, remove, clear and prefetch return typed values', async () => {
    const manager = await started({
      keyRules: [{ rule: 'dropParams', params: ['token'] }],
    });

    expect(
      await manager.explainKey('https://cdn.example.com/a/b.m3u8?token=1')
    ).toEqual({
      // the spelling `dump` lists and `remove` takes: the file name
      key: expect.stringMatching(/^react-native-cache-video-[0-9a-f]+\.m3u8$/),
      rule: 'dropParams token',
      applied: [{ index: 0, rule: 'dropParams token' }],
    });
    expect(await manager.dump()).toEqual([]);
    expect(await manager.status()).toEqual({
      cache: {
        policy: 'free',
        capacity: 1,
        entries: 0,
        files: 0,
        bytes: 0,
      },
      prefetch: { queued: 0, active: 0, done: 0, failed: 0, paused: false },
    });
    expect(await manager.remove(FILE)).toBe(false);
    expect(await manager.clear()).toBe(0);
    expect(await manager.prefetch(['https://cdn.example.com/a.m3u8'])).toBe(1);
    expect(mock.__rustConfiguration().prefetched).toEqual([
      'https://cdn.example.com/a.m3u8',
    ]);
    expect(await manager.status()).toMatchObject({
      prefetch: { queued: 1 },
    });
    manager.disableBridgeServer();
  });

  it.each([
    [{}, 'free'],
    [{ cache: { maxVideos: 4 } }, 'lfu'],
    [{ cache: { maxBytes: 4096 } }, 'lfu-size'],
  ])(
    '21.6 status with %j: the core names its policy %s and status resolves',
    async (config, name) => {
      const manager = await started(config);
      const status = await manager.status();
      expect(status.cache.policy).toBe(name);
      manager.disableBridgeServer();
    }
  );

  it('21.6 a policy name the core does not emit is refused, not passed on', async () => {
    const manager = await started({});
    mock.rustIndexStatus.mockResolvedValueOnce(
      JSON.stringify({
        policy: 'fifo',
        capacity: 1,
        entries: 0,
        files: 0,
        bytes: 0,
      })
    );
    expect((await rejection(manager.status())).code).toBe('CORE_REFUSED');
    manager.disableBridgeServer();
  });

  it('21.1 explainKey spells a key as dump lists it, so remove takes it', async () => {
    const manager = await withIndexed();
    const { key } = await manager.explainKey('https://cdn.example.com/a.m3u8');
    // the owner file name `dump` lists: prefix, hash, extension
    expect(key).toMatch(/^react-native-cache-video-[^/]+\.m3u8$/);
    // the core answers with the bare name; it is not prefixed twice
    mock.rustExplainKey.mockResolvedValueOnce(
      JSON.stringify({ code: 0, key: key, rule: null, applied: [] })
    );
    expect(
      (await manager.explainKey('https://cdn.example.com/a.m3u8')).key
    ).toBe(key);
    expect(await manager.remove(key)).toBe(false);
    manager.disableBridgeServer();
  });

  it('21.1 dump, remove and clear see what the index lists', async () => {
    const manager = await withIndexed();
    await manager.registerIndexedFile(
      'https://cdn.example.com/aaa.m3u8',
      manager.cacheFolder + FILE,
      10
    );
    const listed = await manager.dump();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ size: 10, files: 1, loose: false });
    expect(await manager.status()).toMatchObject({
      cache: { entries: 1, files: 1, bytes: 10 },
    });
    expect(await manager.remove(listed[0]!.key)).toBe(true);
    expect(await manager.dump()).toEqual([]);

    // remove deleted the file: put it back, and clear takes it again
    require('../__mock__/react-native-blob-util').__seedFile(
      manager.cacheFolder + FILE,
      'x'.repeat(10)
    );
    await manager.registerIndexedFile(
      'https://cdn.example.com/aaa.m3u8',
      manager.cacheFolder + FILE,
      10
    );
    expect(await manager.clear()).toBe(1);
    expect(await manager.dump()).toEqual([]);
    manager.disableBridgeServer();
  });

  it('21.2 boundaries: dump of an empty cache, prefetch([]), remove of an unknown key', async () => {
    const manager = await started({});

    expect(await manager.dump()).toEqual([]);
    mock.rustPrefetch.mockClear();
    expect(await manager.prefetch([])).toBe(0);
    expect(mock.rustPrefetch).not.toHaveBeenCalled();
    expect(await manager.remove('react-native-cache-video-nope.m3u8')).toBe(
      false
    );
    manager.disableBridgeServer();
  });

  it('21.2 an address with no key is an invalid argument', async () => {
    const manager = await started({});
    const error = await rejection(manager.explainKey('not a url'));
    expect(error.code).toBe('INVALID_ARGUMENT');
    manager.disableBridgeServer();
  });

  it.each([
    ['explainKey(null)', (m: any) => m.explainKey(null), 'rustExplainKey'],
    ['explainKey(42)', (m: any) => m.explainKey(42), 'rustExplainKey'],
    ['explainKey("")', (m: any) => m.explainKey(''), 'rustExplainKey'],
    ['remove(42)', (m: any) => m.remove(42), 'rustIndexRemove'],
    ['remove(null)', (m: any) => m.remove(null), 'rustIndexRemove'],
    ["prefetch('x')", (m: any) => m.prefetch('x'), 'rustPrefetch'],
    ['prefetch(null)', (m: any) => m.prefetch(null), 'rustPrefetch'],
    ['prefetch([1])', (m: any) => m.prefetch([1]), 'rustPrefetch'],
    ["prefetch([''])", (m: any) => m.prefetch(['']), 'rustPrefetch'],
  ])(
    '21.3 %s rejects with a typed error and calls nothing native',
    async (_name, call, method) => {
      const manager = await started({});
      mock[method].mockClear();

      const error = await rejection(call(manager));

      expect(error.code).toBe('INVALID_ARGUMENT');
      expect(typeof error.field).toBe('string');
      expect(mock[method]).not.toHaveBeenCalled();
      expect(mock.__contractViolations).toEqual([]);
      manager.disableBridgeServer();
    }
  );

  it.each([
    ['explainKey', (m: any) => m.explainKey('https://a.example/x.m3u8')],
    ['dump', (m: any) => m.dump()],
    ['status', (m: any) => m.status()],
    ['remove', (m: any) => m.remove('react-native-cache-video-a.m3u8')],
    ['clear', (m: any) => m.clear()],
    ['prefetch', (m: any) => m.prefetch(['https://a.example/x.m3u8'])],
  ])(
    '21.4 %s before configure is rejected with a stable code',
    async (_name, call) => {
      const manager = newManager();

      const error = await rejection(call(manager));

      expect(error.code).toBe('NOT_CONFIGURED');
      expect(mock.rustExplainKey).not.toHaveBeenCalled();
      expect(mock.rustIndexDump).not.toHaveBeenCalled();
      expect(mock.rustIndexClear).not.toHaveBeenCalled();
      expect(mock.rustPrefetch).not.toHaveBeenCalled();
    }
  );

  it('21.4 after configure with the legacy engine they are rejected too', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const manager = newManager();
    await manager.configure({ legacyJsProxy: true });

    expect((await rejection(manager.dump())).code).toBe('NOT_CONFIGURED');
  });

  it.each([
    [
      'explainKey',
      (m: any) => m.explainKey('https://a.example/x.m3u8'),
      'rustExplainKey',
    ],
    ['dump', (m: any) => m.dump(), 'rustIndexDump'],
    ['status', (m: any) => m.status(), 'rustIndexStatus'],
    ['remove', (m: any) => m.remove('k'), 'rustIndexRemove'],
    ['clear', (m: any) => m.clear(), 'rustIndexClear'],
    [
      'prefetch',
      (m: any) => m.prefetch(['https://a.example/x.m3u8']),
      'rustPrefetch',
    ],
  ])(
    '21.5 the native %s call rejects: the native code reaches the developer',
    async (_name, call, method) => {
      const manager = await started({});
      mock[method].mockImplementationOnce(() =>
        Promise.reject(
          Object.assign(new Error('native broke'), { code: 'RUST_CALL_FAILED' })
        )
      );

      const error = await rejection(call(manager));

      expect(error.code).toBe('RUST_CALL_FAILED');
      expect(error.message).toBe('native broke');
      manager.disableBridgeServer();
    }
  );

  it('21.5 a refusal in the core answer is CORE_REFUSED with its field', async () => {
    const manager = await started({});
    mock.rustIndexDump.mockImplementationOnce(() =>
      Promise.resolve(JSON.stringify({ code: -3, error: 'no-index' }))
    );

    const error = await rejection(manager.dump());

    expect(error.code).toBe('CORE_REFUSED');
    expect(error.message).toContain('no-index');
    manager.disableBridgeServer();
  });

  it('21.5 an answer that is not what the core promises is refused, not passed on', async () => {
    const manager = await started({});
    mock.rustIndexDump.mockImplementationOnce(() =>
      Promise.resolve('nonsense')
    );

    expect((await rejection(manager.dump())).code).toBe('CORE_REFUSED');
    manager.disableBridgeServer();
  });
});
