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
import {
  poll,
  CANDIDATES,
  request,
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
