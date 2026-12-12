/**
 * The JS side of the core's conversation with the developer: the poll hands an
 * eviction request to the developer's policy and sends its answer back, hands
 * access batches and log events to the developer's handlers, and the typed
 * calls reject wrong arguments before any native call (REQ-20, REQ-21).
 *
 * A Jest test against the mock does not prove the native methods refuse a null
 * or a wrong type; `scripts/acceptance/rust-bad-values.sh` runs the real ones.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const PORT = 50324;
const POLL_MS = 500;

const newManager = () => new CacheManager('core-bridge-test', true);

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

/** One poll of the core, as the manager makes it every half second. */
const poll = () => jest.advanceTimersByTimeAsync(POLL_MS);

const CANDIDATES = [
  {
    key: 'react-native-cache-video-aaa.m3u8',
    size: 10,
    count: 1,
    lastAccess: 1,
  },
  {
    key: 'react-native-cache-video-bbb.m3u8',
    size: 20,
    count: 2,
    lastAccess: 2,
  },
  {
    key: 'react-native-cache-video-ccc.mp4',
    size: 30,
    count: 3,
    lastAccess: 3,
  },
];

const request = (id: number) => ({
  id,
  policy: 'lfu',
  capacity: 2,
  entries: 3,
  bytes: 60,
  candidates: CANDIDATES,
  protected: [],
});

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

async function started(config: any) {
  const manager = newManager();
  await manager.configure(config);
  await manager.enableBridgeServer(PORT);
  return manager;
}

describe('REQ-20: eviction, batches and log events in the poll', () => {
  it('20.1 the policy picks two keys: the reply carries the request id and those keys; a log event and a batch arrive', async () => {
    const chooseVictims = jest.fn(() => [
      CANDIDATES[0]!.key,
      CANDIDATES[1]!.key,
    ]);
    const onAccessBatch = jest.fn();
    const onLog = jest.fn();
    const manager = await started({
      cache: { maxVideos: 2, chooseVictims, onAccessBatch },
      logging: { level: 'info', onLog },
    });
    const event = {
      ts: 5,
      level: 'info',
      event: 'request',
      module: 'server',
      key: 'k',
    };
    mock.__setRustPollExtras({
      evictionRequest: request(7),
      accessBatch: [{ key: 'react-native-cache-video-aaa.m3u8', count: 3 }],
      log: { events: [event], lost: 0 },
    });

    await poll();

    expect(chooseVictims).toHaveBeenCalledTimes(1);
    expect((chooseVictims.mock.calls[0] as any[])[0]).toEqual(CANDIDATES);
    expect(mock.rustEvictionReply).toHaveBeenCalledWith(
      7,
      JSON.stringify([CANDIDATES[0]!.key, CANDIDATES[1]!.key])
    );
    expect(mock.__rustEvictionReplies()).toEqual([
      expect.objectContaining({ requestId: 7, outcome: 'applied' }),
    ]);
    expect(onAccessBatch).toHaveBeenCalledWith([
      { key: 'react-native-cache-video-aaa.m3u8', count: 3 },
    ]);
    expect(onLog).toHaveBeenCalledWith(event);
    manager.disableBridgeServer();
  });

  it('20.2 an empty list is sent as it is', async () => {
    const manager = await started({
      cache: { maxVideos: 2, chooseVictims: () => [] },
    });
    mock.__setRustPollExtras({ evictionRequest: request(1) });

    await poll();

    expect(mock.rustEvictionReply).toHaveBeenCalledWith(1, '[]');
    manager.disableBridgeServer();
  });

  it('20.2 a promise is awaited', async () => {
    const manager = await started({
      cache: {
        maxVideos: 2,
        chooseVictims: async () => {
          await Promise.resolve();
          return [CANDIDATES[2]!.key];
        },
      },
    });
    mock.__setRustPollExtras({ evictionRequest: request(2) });

    await poll();

    expect(mock.rustEvictionReply).toHaveBeenCalledWith(
      2,
      JSON.stringify([CANDIDATES[2]!.key])
    );
    manager.disableBridgeServer();
  });

  it('20.3 a policy that throws: no reply is sent and the fault is a log event', async () => {
    const onLog = jest.fn();
    const manager = await started({
      cache: {
        maxVideos: 2,
        chooseVictims: () => {
          throw new Error('policy broke');
        },
      },
      logging: { level: 'warn', onLog },
    });
    mock.__setRustPollExtras({ evictionRequest: request(3) });

    await poll();

    expect(mock.rustEvictionReply).not.toHaveBeenCalled();
    expect(onLog).toHaveBeenCalledWith(
      expect.objectContaining({
        level: 'warn',
        event: 'eviction_policy_threw',
        requestId: 3,
        message: 'policy broke',
      })
    );
    manager.disableBridgeServer();
  });

  it.each([
    ['a string', 'react-native-cache-video-aaa.m3u8', 'is not a list of keys'],
    ['a number', 7, 'is not a list of keys'],
    [
      'keys that are not candidates',
      ['react-native-cache-video-zzz.mp4'],
      'keys that are not candidates',
    ],
  ])(
    '20.3 a policy that returns %s: sent as it is, the core refuses it, each is a log event',
    async (_name, answer, reason) => {
      const onLog = jest.fn();
      const manager = await started({
        cache: { maxVideos: 2, chooseVictims: () => answer },
        logging: { level: 'warn', onLog },
      });
      mock.__setRustPollExtras({ evictionRequest: request(4) });

      await poll();

      expect(mock.rustEvictionReply).toHaveBeenCalledWith(
        4,
        JSON.stringify(answer)
      );
      expect(mock.__rustEvictionReplies()).toEqual([
        expect.objectContaining({ requestId: 4, outcome: 'rejected' }),
      ]);
      const events = onLog.mock.calls.map(([event]) => event);
      expect(events).toEqual([
        expect.objectContaining({
          event: 'eviction_policy_invalid',
          reason: expect.stringContaining(reason.replace(/^is /, '')),
        }),
        expect.objectContaining({ event: 'eviction_reply_rejected' }),
      ]);
      manager.disableBridgeServer();
    }
  );

  it('20.3 a policy that returns nothing is sent as null and refused by the core', async () => {
    const manager = await started({
      cache: { maxVideos: 2, chooseVictims: () => undefined as any },
    });
    mock.__setRustPollExtras({ evictionRequest: request(5) });

    await poll();

    expect(mock.rustEvictionReply).toHaveBeenCalledWith(5, 'null');
    manager.disableBridgeServer();
  });

  it('20.3 events are held to the configured level: with it off nothing reaches onLog', async () => {
    const onLog = jest.fn();
    const manager = await started({
      cache: { maxVideos: 2, chooseVictims: () => 'x' as any },
      logging: { onLog },
    });
    mock.__setRustPollExtras({ evictionRequest: request(6) });

    await poll();

    expect(onLog).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it('20.3 a handler that throws does not stop the poll', async () => {
    const onAccessBatch = jest.fn(() => {
      throw new Error('handler broke');
    });
    const onLog = jest.fn(() => {
      throw new Error('log handler broke');
    });
    const manager = await started({
      cache: { maxVideos: 2, onAccessBatch },
      logging: { level: 'warn', onLog },
    });
    mock.__setRustPollExtras({
      accessBatch: [{ key: 'react-native-cache-video-aaa.m3u8', count: 1 }],
      log: {
        events: [{ ts: 1, level: 'warn', event: 'x', module: 'm' }],
        lost: 2,
      },
    });
    await poll();
    mock.__setRustPollExtras({
      accessBatch: [{ key: 'react-native-cache-video-aaa.m3u8', count: 1 }],
    });
    await poll();

    expect(onAccessBatch).toHaveBeenCalledTimes(2);
    expect(manager.serverState.status).toBe('ready');
    manager.disableBridgeServer();
  });

  it('20.1 a log ring that overflowed is told once, with the total lost', async () => {
    const onLog = jest.fn();
    const manager = await started({ logging: { level: 'warn', onLog } });
    const log = { events: [], lost: 12 };
    mock.__setRustPollExtras({ log });
    await poll();
    mock.__setRustPollExtras({ log });
    await poll();
    mock.__setRustPollExtras({ log: { events: [], lost: 15 } });
    await poll();

    expect(onLog.mock.calls.map(([event]) => event.lost)).toEqual([12, 15]);
    manager.disableBridgeServer();
  });

  it('20.4 two polls in a row with the same pending request: the policy is called once', async () => {
    const chooseVictims = jest.fn(() => [CANDIDATES[0]!.key]);
    const manager = await started({ cache: { maxVideos: 2, chooseVictims } });
    mock.__setRustPollExtras({ evictionRequest: request(9) }, true);

    await poll();
    await poll();
    await poll();

    expect(chooseVictims).toHaveBeenCalledTimes(1);
    expect(mock.rustEvictionReply).toHaveBeenCalledTimes(1);
    manager.disableBridgeServer();
  });

  it('20.4 a new request id is a new call', async () => {
    const chooseVictims = jest.fn(() => []);
    const manager = await started({ cache: { maxVideos: 2, chooseVictims } });
    mock.__setRustPollExtras({ evictionRequest: request(10) });
    await poll();
    mock.__setRustPollExtras({ evictionRequest: request(11) });
    await poll();

    expect(chooseVictims).toHaveBeenCalledTimes(2);
    manager.disableBridgeServer();
  });

  it('20.5 the JS thread is blocked past the timeout: the core fell back and the late reply is dropped', async () => {
    const onLog = jest.fn();
    const manager = await started({
      cache: {
        maxVideos: 2,
        chooseVictims: () => {
          // the thread is busy for longer than the core waits
          const until = Date.now() + 40;
          while (Date.now() < until) {
            // blocked
          }
          return [CANDIDATES[0]!.key];
        },
      },
      logging: { level: 'warn', evictionTimeoutMs: 20, onLog },
    });
    expect(mock.__rustConfiguration().evictionTimeoutMs).toBe(20);
    mock.__setRustPollExtras({ evictionRequest: request(12) });

    await poll();

    expect(mock.__rustEvictionReplies()).toEqual([
      expect.objectContaining({ requestId: 12, outcome: 'dropped' }),
    ]);
    expect(onLog).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'eviction_reply_dropped',
        requestId: 12,
      })
    );
    expect(manager.serverState.status).toBe('ready');
    manager.disableBridgeServer();
  });

  it('20.1 without chooseVictims the core decides: no request is answered, no developer policy started', async () => {
    const manager = await started({ cache: { maxVideos: 2 } });
    mock.__setRustPollExtras({ evictionRequest: request(13) });

    await poll();

    expect(mock.rustEvictionReply).not.toHaveBeenCalled();
    expect(mock.rustEvictionStart).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });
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

describe('REQ-28: the app state reaches the core', () => {
  const flush = () => jest.advanceTimersByTimeAsync(0);

  it('28.1 the app goes to the background with runInBackground false: the core is told', async () => {
    const manager = await started({ prefetch: { runInBackground: false } });
    mock.rustPrefetchAppState.mockClear();

    manager.reportAppState('background');
    await flush();

    expect(mock.rustPrefetchAppState).toHaveBeenCalledWith(true);
    expect(mock.__rustConfiguration().appInBackground).toBe(true);

    manager.reportAppState('active');
    await flush();
    expect(mock.__rustConfiguration().appInBackground).toBe(false);
    manager.disableBridgeServer();
  });

  it('28.1 the state is sent when the core is ready and resent at the next serve', async () => {
    const manager = newManager();
    await manager.configure({ prefetch: { runInBackground: false } });
    manager.reportAppState('background');
    await flush();
    // the core is not ready yet: nothing is sent
    mock.rustPrefetchAppState.mockClear();

    await manager.enableBridgeServer(PORT);
    await flush();
    expect(mock.rustPrefetchAppState).toHaveBeenCalledTimes(1);
    expect(mock.rustPrefetchAppState).toHaveBeenLastCalledWith(true);

    // the provider stops the server in the background and starts it again
    manager.disableBridgeServer();
    mock.rustPrefetchAppState.mockClear();
    await manager.enableBridgeServer(PORT);
    await flush();
    expect(mock.rustPrefetchAppState).toHaveBeenCalledTimes(1);
    expect(mock.rustPrefetchAppState).toHaveBeenLastCalledWith(true);
    manager.disableBridgeServer();
  });

  it('28.2 background, active and background again at once: the last state wins', async () => {
    const manager = await started({});
    mock.rustPrefetchAppState.mockClear();

    manager.reportAppState('background');
    manager.reportAppState('active');
    manager.reportAppState('background');
    await flush();

    expect(mock.__rustConfiguration().appInBackground).toBe(true);
    manager.reportAppState('active');
    manager.reportAppState('background');
    manager.reportAppState('active');
    await flush();
    expect(mock.__rustConfiguration().appInBackground).toBe(false);
    const calls = mock.rustPrefetchAppState.mock.calls.map(
      (call: any[]) => call[0]
    );
    expect(calls[calls.length - 1]).toBe(false);
    manager.disableBridgeServer();
  });

  it('28.2 the same state twice is sent once', async () => {
    const manager = await started({});
    manager.reportAppState('background');
    await flush();
    mock.rustPrefetchAppState.mockClear();

    manager.reportAppState('background');
    await flush();

    expect(mock.rustPrefetchAppState).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it('28.4 a change before configure is sent after the core starts', async () => {
    const manager = newManager();
    mock.rustPrefetchAppState.mockClear();
    manager.reportAppState('background');
    await flush();
    expect(mock.rustPrefetchAppState).not.toHaveBeenCalled();

    await manager.configure({ prefetch: { runInBackground: false } });
    expect(mock.rustPrefetchAppState).not.toHaveBeenCalled();
    await manager.enableBridgeServer(PORT);
    await flush();

    expect(mock.rustPrefetchAppState).toHaveBeenCalledWith(true);
    expect(mock.__rustConfiguration().appInBackground).toBe(true);
    manager.disableBridgeServer();
  });

  it('28.5 the native call rejects: it is a log event and nothing crashes', async () => {
    const onLog = jest.fn();
    const manager = await started({ logging: { level: 'warn', onLog } });
    mock.rustPrefetchAppState.mockClear();
    mock.rustPrefetchAppState.mockRejectedValueOnce(
      Object.assign(new Error('native broke'), { code: 'RUST_CALL_FAILED' })
    );

    manager.reportAppState('background');
    await flush();

    expect(onLog).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'warn', event: 'app_state_failed' })
    );
    // the core never heard it: the next report sends the state again
    manager.reportAppState('background');
    await flush();
    expect(mock.rustPrefetchAppState).toHaveBeenCalledTimes(2);
    expect(mock.__rustConfiguration().appInBackground).toBe(true);
    manager.disableBridgeServer();
  });
});

describe('a policy that never answers', () => {
  it('does not stop the next poll: a later log event still arrives', async () => {
    const onLog = jest.fn();
    const manager = await started({
      cache: {
        maxVideos: 2,
        chooseVictims: () => new Promise<string[]>(() => {}),
      },
      logging: { level: 'info', onLog },
    });
    mock.__setRustPollExtras({ evictionRequest: request(30) });
    await poll();

    const event = {
      ts: 9,
      level: 'info',
      event: 'request',
      module: 'server',
    };
    mock.__setRustPollExtras({ log: { events: [event], lost: 0 } });
    await poll();

    expect(onLog).toHaveBeenCalledWith(event);
    manager.disableBridgeServer();
  });
});
