/** core-bridge — REQ-28 app state and a policy that never answers. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';
import {
  PORT,
  newManager,
  poll,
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
