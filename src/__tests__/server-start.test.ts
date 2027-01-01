/**
 * Result-bearing native start + serverState S1 truth.
 *
 * UC-StartCacheServer: serverState {status, port} is driven ONLY by the
 * settled native start promise (INV-01), `port` is non-null iff status is
 * 'ready', disable lands 'idle', and results settling for a cancelled enable
 * cycle are ignored (INV-04 / RH4 StrictMode churn).
 */
import { CacheManager, __resetServerStateForTests } from '../ProxyCacheManager';
import { resetTestHarness } from '../__mock__/harness';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';

const PORT = 50123;

const rustServe = NativeProxyMock.rustServe as jest.Mock;
const rustStop = NativeProxyMock.rustStop as jest.Mock;

// flush pending microtasks so in-flight promise chains settle
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('server-start: serverState S1', () => {
  let manager: CacheManager;

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    NativeProxyMock.__enableRustIndex();
    manager = new CacheManager();
  });

  afterEach(() => manager.disableBridgeServer());

  it('starts idle with a null port', () => {
    expect(manager.serverState).toEqual({ status: 'idle', port: null });
  });

  it('confirmed start: native resolve → {ready, boundPort}', async () => {
    await manager.enableBridgeServer(PORT);

    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(rustServe).toHaveBeenCalledWith(
      PORT,
      manager.cacheFolder,
      expect.any(String)
    );
  });

  it('ready reflects the NATIVE-reported bound port, not the requested one', async () => {
    // the core binds another port than it was asked for
    const serve = rustServe.getMockImplementation()!;
    rustServe.mockImplementationOnce((_port, folder, denylist) =>
      serve(51000, folder, denylist)
    );

    await manager.enableBridgeServer(PORT);

    expect(manager.serverState).toEqual({ status: 'ready', port: 51000 });
  });

  it('TS-INV-01: state stays starting (never ready, port null) while native start is pending', async () => {
    rustServe.mockImplementationOnce(
      () => new Promise(() => {}) // never settles
    );

    // deliberately not awaited — the promise can never settle
    manager.enableBridgeServer(PORT);
    await flush();

    expect(manager.serverState.status).toBe('starting');
    expect(manager.serverState.port).toBeNull();

    // "after >1s": no timer flips the state either
    jest.useFakeTimers();
    jest.advanceTimersByTime(1500);
    jest.useRealTimers();
    await flush();

    expect(manager.serverState.status).toBe('starting');
    expect(manager.serverState.port).toBeNull();
  });

  it('native reject on every attempt → rejection propagated, state failed (never ready), port null', async () => {
    const taken = () => Promise.reject(new Error('EADDRINUSE'));
    rustServe
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken);

    await expect(manager.enableBridgeServer(PORT)).rejects.toThrow(
      'EADDRINUSE'
    );

    expect(manager.serverState.status).toBe('failed');
    expect(manager.serverState.port).toBeNull();
  });

  it('disableBridgeServer stops the server and lands {idle, null}', async () => {
    await manager.enableBridgeServer(PORT);

    manager.disableBridgeServer();

    expect(manager.serverState).toEqual({ status: 'idle', port: null });
    expect(rustStop).toHaveBeenCalled();
  });

  it('TS-INV-04: a stale success settling after disable is ignored (state reflects the last cycle)', async () => {
    let resolveFirst: (port: number) => void = () => {};
    rustServe.mockImplementationOnce(
      () => new Promise((resolve) => (resolveFirst = resolve))
    );

    const firstEnable = manager.enableBridgeServer(50001); // stays pending
    await flush();
    manager.disableBridgeServer(); // cancels cycle 1

    await manager.enableBridgeServer(50002);
    expect(manager.serverState).toEqual({ status: 'ready', port: 50002 });

    // the cancelled attempt settles late — it must not touch state
    resolveFirst(50001);
    await firstEnable;

    expect(manager.serverState).toEqual({ status: 'ready', port: 50002 });
  });

  it('TS-INV-04: a stale failure settling after disable neither rejects nor overwrites state', async () => {
    let rejectFirst: (err: Error) => void = () => {};
    rustServe.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (rejectFirst = reject))
    );

    const firstEnable = manager.enableBridgeServer(50001); // stays pending
    await flush();
    manager.disableBridgeServer(); // cancels cycle 1

    await manager.enableBridgeServer(50002);

    rejectFirst(new Error('stale bind failure'));
    await expect(firstEnable).resolves.toBeUndefined(); // ignored, no retry storm

    expect(manager.serverState).toEqual({ status: 'ready', port: 50002 });
    // stale rejection triggered no extra native start (2 enables = 2 calls)
    expect(rustServe).toHaveBeenCalledTimes(2);
  });
});
