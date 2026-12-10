/**
 * Starting the Rust core from JavaScript: a random port, three tries, a stop
 * and start around the background, and a rejection for a bad value.
 */
import { DeviceEventEmitter } from 'react-native';
import {
  CacheManager,
  getServerState,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import { cancelInRustCore, startRustCore } from '../Libs/rustCore';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import {
  MAX_PORT,
  MIN_PORT,
  SERVER_START_FAILED_EVENT,
} from '../Utils/constants';
import { portGenerate } from '../Utils/util';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const VIDEO = 'https://cdn.example.com/v/index.m3u8';

const taken = () => Promise.reject(new Error('address in use'));
const triedPorts = (): number[] =>
  NativeProxyMock.rustServe.mock.calls.map(
    (call: unknown[]) => call[0] as number
  );

describe('the life of the Rust server', () => {
  let manager: CacheManager;

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    manager = new CacheManager('rust-lifecycle', true);
    manager.rustPlayback = true;
  });

  afterEach(() => {
    manager.disableBridgeServer();
    DeviceEventEmitter.removeAllListeners(SERVER_START_FAILED_EVENT);
  });

  it('binds a random port and reports it', async () => {
    const port = portGenerate();
    expect(port).toBeGreaterThanOrEqual(MIN_PORT);
    expect(port).toBeLessThanOrEqual(MAX_PORT);

    await manager.enableBridgeServer(port);

    expect(triedPorts()).toEqual([port]);
    expect(getServerState()).toEqual({ status: 'ready', port });
    expect(manager.reverseProxyURL(VIDEO)).toContain(`127.0.0.1:${port}/`);
  });

  it('succeeds on the third port when the first two are taken', async () => {
    NativeProxyMock.rustServe
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken);

    await manager.enableBridgeServer(50001);

    const ports = triedPorts();
    expect(ports).toHaveLength(3);
    expect(new Set(ports).size).toBe(3);
    expect(getServerState()).toEqual({ status: 'ready', port: ports[2] });
  });

  it('is failed after three refused ports', async () => {
    NativeProxyMock.rustServe
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken)
      .mockImplementationOnce(taken);
    const failures: unknown[] = [];
    DeviceEventEmitter.addListener(SERVER_START_FAILED_EVENT, (event) =>
      failures.push(event)
    );

    await expect(manager.enableBridgeServer(50001)).rejects.toThrow(
      'address in use'
    );

    expect(triedPorts()).toHaveLength(3);
    expect(getServerState()).toEqual({ status: 'failed', port: null });
    expect(failures).toEqual([{ reason: 'address in use', attempts: 3 }]);
  });

  it('stops for the background and serves again in the foreground', async () => {
    await manager.enableBridgeServer(50001);
    manager.disableBridgeServer('backgrounded');
    expect(NativeProxyMock.rustStop).toHaveBeenCalledTimes(1);

    await manager.enableBridgeServer(50002);

    expect(triedPorts()).toEqual([50001, 50002]);
    expect(getServerState()).toEqual({ status: 'ready', port: 50002 });
  });

  it('handles in the library a rejection of the (mocked) native call', async () => {
    for (const port of [-1, 65536, 1.5, NaN]) {
      await expect(startRustCore(port, '/cache/')).rejects.toMatchObject({
        code: 'RUST_START_FAILED',
      });
    }
    NativeProxyMock.__setRustCancelRejection('bad value');
    await expect(cancelInRustCore('a.m3u8', true)).resolves.toEqual([]);
  });

  it('recovers from a rejected port with a fresh one', async () => {
    await manager.enableBridgeServer(70000);

    const ports = triedPorts();
    expect(ports[0]).toBe(70000);
    expect(getServerState()).toEqual({ status: 'ready', port: ports[1] });
  });
});
