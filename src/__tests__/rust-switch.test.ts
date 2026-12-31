/**
 * The manager's `rustPlayback` flag, with no `configure`: the Rust core serves
 * only when it is on and no `urlKeyExtractor` is set; otherwise the JavaScript
 * proxy serves as before. The provider no longer takes the option.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, subscribeServerState, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');
const { reverseProxyURL } =
  require('../Utils/util') as typeof import('../Utils/util');

const rustServe = NativeProxyMock.rustServe as jest.Mock;
const rustStop = NativeProxyMock.rustStop as jest.Mock;
const jsStart = NativeProxyMock.start as jest.Mock;
const jsStop = NativeProxyMock.stop as jest.Mock;

const PORT = 50123;
const VIDEO = 'https://cdn.example.com/hls/index.m3u8?token=t';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function newManager(rustPlayback: boolean) {
  const manager = new CacheManager('rust-switch-test', true);
  manager.rustPlayback = rustPlayback;
  return manager;
}

async function started(rustPlayback: boolean) {
  const manager = newManager(rustPlayback);
  await manager.enableBridgeServer(PORT);
  return manager;
}

const originalServe = rustServe.getMockImplementation()!;

describe('rustPlayback', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    jsStart.mockImplementation((port: number) => Promise.resolve(port));
    rustServe.mockImplementation(originalServe);
    rustStop.mockImplementation(() => {});
    jsStop.mockImplementation(() => {});
  });

  it('on, with no extractor: starts the core and keeps the address form', async () => {
    const manager = await started(true);

    expect(rustServe).toHaveBeenCalledTimes(1);
    const [port, folder, denylist] = rustServe.mock.calls[0];
    expect(folder).toBe(manager.cacheFolder);
    expect(denylist).toBe('Expires\nSignature\nKey-Pair-Id\nPolicy\ntoken\n');
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'ready', port });
    const secret = await NativeProxyMock.rustSecret();
    expect(manager.reverseProxyURL(VIDEO)).toBe(
      reverseProxyURL(VIDEO, port, secret)
    );
    expect(NativeProxyMock.__contractViolations).toEqual([]);
  });

  it('hands the configured denylist to the core', async () => {
    CacheKeyPolicy.setDefaultCacheKeyPolicy({ denylistParams: ['sig', 'e'] });

    const manager = await started(true);

    expect(rustServe).toHaveBeenCalledWith(
      PORT,
      manager.cacheFolder,
      'sig\ne\n'
    );
  });

  it('off: the JavaScript proxy serves', async () => {
    const manager = await started(false);

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
    expect(rustStop).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('ready');
  });

  it('on with a urlKeyExtractor: the JavaScript proxy serves', async () => {
    CacheKeyPolicy.setDefaultCacheKeyPolicy({
      urlKeyExtractor: (url) => url,
    });

    const manager = await started(true);

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('ready');
  });

  it('toggled with a new manager: one server runs and readiness follows it', async () => {
    const seen: string[] = [];
    subscribeServerState(({ status }) => seen.push(status));
    const running = { rust: false, js: false };
    rustServe.mockImplementation((port: number) => {
      running.rust = true;
      return Promise.resolve(port);
    });
    jsStart.mockImplementation((port: number) => {
      running.js = true;
      return Promise.resolve(port);
    });
    rustStop.mockImplementation(() => {
      running.rust = false;
    });
    jsStop.mockImplementation(() => {
      running.js = false;
    });

    let manager = await started(false);
    await flush();
    expect(running).toEqual({ rust: false, js: true });

    for (const rustPlayback of [true, false, true]) {
      seen.length = 0;
      const next = newManager(rustPlayback);
      manager.disableBridgeServer();
      await next.enableBridgeServer(PORT);
      manager = next;
      await flush();

      expect(running).toEqual({ rust: rustPlayback, js: !rustPlayback });
      expect(seen[seen.length - 1]).toBe('ready');
      expect(seen).toContain('idle');
      expect(manager.serverState.status).toBe('ready');
    }

    manager.disableBridgeServer();
    expect(running).toEqual({ rust: false, js: false });
  });

  it('changed on the same manager: the other server takes over', async () => {
    const manager = await started(true);
    rustStop.mockClear();

    manager.rustPlayback = false;
    await manager.enableBridgeServer(PORT);

    expect(rustStop).toHaveBeenCalled();
    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(manager.serverState.status).toBe('ready');
  });

  it('stops the core when the app goes to the background', async () => {
    const manager = await started(true);
    rustStop.mockClear();
    jsStop.mockClear();

    manager.disableBridgeServer('backgrounded');

    expect(rustStop).toHaveBeenCalledTimes(1);
    expect(jsStop).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'idle', port: null });
  });

  it('on in an app built without the core: failed, and the origin address plays', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    NativeProxyMock.__setRustCoreMissing();
    const manager = newManager(true);

    await expect(manager.enableBridgeServer(PORT)).rejects.toThrow();

    expect(manager.serverState).toEqual({ status: 'failed', port: null });
    expect(rustServe).toHaveBeenCalledTimes(3);
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('SERVER_START_FAILED')
    );
    warn.mockRestore();
  });
});
