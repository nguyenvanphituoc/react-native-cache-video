/**
 * The secret of the Rust core's server: the proxy address carries the one of
 * this start, and without a secret the server is not ready. What the core does
 * with it is checked by rust/tests/secret.rs.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, getServerState, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const { reverseProxyURL } =
  require('../Utils/util') as typeof import('../Utils/util');
const { URL: LibraryURL } =
  require('../Utils/url') as typeof import('../Utils/url');

const rustSecret = NativeProxyMock.rustSecret as jest.Mock;
const rustStop = NativeProxyMock.rustStop as jest.Mock;

const PORT = 50123;
const VIDEO = 'https://cdn.example.com/hls/index.m3u8?token=t';

const rustManager = () => new CacheManager();

const secretOf = (address: string) =>
  /[?&]__rncv_secret=([^&]*)/.exec(address)?.[1];

const originOf = (address: string) =>
  new LibraryURL(address).searchParams.get('__hls_origin_url');

describe('the secret of the Rust server', () => {
  let warn: jest.SpyInstance;

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    NativeProxyMock.__enableRustIndex();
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

  it('changes with a restart, while the origin address stays', async () => {
    const manager = rustManager();
    await manager.enableBridgeServer(PORT);
    const before = manager.reverseProxyURL(VIDEO);

    manager.disableBridgeServer('backgrounded');
    await manager.enableBridgeServer(PORT);
    const after = manager.reverseProxyURL(VIDEO);

    expect(secretOf(after)).toMatch(/^[0-9a-f]{32}$/);
    expect(secretOf(after)).not.toBe(secretOf(before));
    expect(originOf(after)).toBe(originOf(before));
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

    expect(manager.serverState).toMatchObject({ status: 'failed', port: null });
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
});
