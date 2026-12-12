/**
 * The secret of the Rust core's server: the proxy address carries the one of
 * this start, and without a secret the server is not ready. What the core does
 * with it is checked by rust/tests/secret.rs.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, getServerState, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');
const { getOriginURL, reverseProxyURL } =
  require('../Utils/util') as typeof import('../Utils/util');

const rustSecret = NativeProxyMock.rustSecret as jest.Mock;
const rustStop = NativeProxyMock.rustStop as jest.Mock;
const jsStart = NativeProxyMock.start as jest.Mock;

const PORT = 50123;
const VIDEO = 'https://cdn.example.com/hls/index.m3u8?token=t';

function rustManager() {
  const manager = new CacheManager('rust-secret-test', true);
  manager.rustPlayback = true;
  return manager;
}

const secretOf = (address: string) =>
  /[?&]__rncv_secret=([^&]*)/.exec(address)?.[1];

const originOf = (address: string) =>
  getOriginURL(address.slice(address.indexOf('/', 'http://'.length)), PORT);

describe('the secret of the Rust server', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    jsStart.mockImplementation((port: number) => Promise.resolve(port));
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => warn.mockRestore());

  it('is in the proxy address, and nowhere in the server state', async () => {
    const manager = rustManager();
    await manager.enableBridgeServer(PORT);
    const secret = await rustSecret.mock.results[0]!.value;

    const address = manager.reverseProxyURL(VIDEO);

    expect(address).toBe(reverseProxyURL(VIDEO, PORT, secret));
    expect(secretOf(address)).toBe(secret);
    expect(originOf(address)).toBe(VIDEO);
    expect(getServerState()).toEqual({ status: 'ready', port: PORT });
    manager.disableBridgeServer();
  });

  it('changes with a restart, while the cached file keeps its name', async () => {
    const manager = rustManager();
    await manager.enableBridgeServer(PORT);
    const before = manager.reverseProxyURL(VIDEO);

    manager.disableBridgeServer('backgrounded');
    await manager.enableBridgeServer(PORT);
    const after = manager.reverseProxyURL(VIDEO);

    expect(secretOf(after)).toMatch(/^[0-9a-f]{32}$/);
    expect(secretOf(after)).not.toBe(secretOf(before));
    // the name comes from the origin address alone
    const name = (address: string) =>
      CacheKeyPolicy.filePathFor(originOf(address)!, manager.cacheFolder, 'p');
    expect(name(after)).toBe(name(before));
    manager.disableBridgeServer();
  });

  it.each<[string, () => void]>([
    [
      'cannot be read',
      () => NativeProxyMock.__setRustSecretRejection('no secret'),
    ],
    ['is empty', () => NativeProxyMock.__setRustSecret('')],
    ['is not one', () => NativeProxyMock.__setRustSecret(null)],
    ['is cut short', () => NativeProxyMock.__setRustSecret('0123abcd')],
  ])('that %s: not ready, and the origin address plays', async (_n, break_) => {
    break_();
    const manager = rustManager();

    await expect(manager.enableBridgeServer(PORT)).rejects.toBeDefined();

    expect(manager.serverState).toEqual({ status: 'failed', port: null });
    expect(rustStop).toHaveBeenCalledTimes(3);
    expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('SERVER_START_FAILED')
    );
  });

  it('that a binary cannot give: not ready either', async () => {
    const method = NativeProxyMock.rustSecret;
    delete (NativeProxyMock as { rustSecret?: unknown }).rustSecret;
    try {
      const manager = rustManager();
      await expect(manager.enableBridgeServer(PORT)).rejects.toBeDefined();
      expect(manager.serverState.status).toBe('failed');
      expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    } finally {
      NativeProxyMock.rustSecret = method;
    }
  });

  it('is not given to the JavaScript proxy', async () => {
    const manager = rustManager();
    await manager.enableBridgeServer(PORT);
    manager.rustPlayback = false;
    await manager.enableBridgeServer(PORT);

    expect(manager.reverseProxyURL(VIDEO)).toBe(reverseProxyURL(VIDEO, PORT));
    expect(secretOf(manager.reverseProxyURL(VIDEO))).toBeUndefined();
    manager.disableBridgeServer();
  });
});
