/**
 * With the Rust core as the engine, an MP4 address gets a core address, so a
 * player reaches the core's MP4 path through the proxy (REQ-26). Other non-HLS
 * addresses stay refused, and the legacy engine is unchanged.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');
const { getOriginURL } =
  require('../Utils/util') as typeof import('../Utils/util');
const { FALLBACK_WARNINGS } =
  require('../Utils/constants') as typeof import('../Utils/constants');

const mock = NativeProxyMock as any;
const PORT = 50325;

const newManager = () => new CacheManager('core-mp4-route-test', true);

const secretOf = (address: string) =>
  /[?&]__rncv_secret=([^&]*)/.exec(address)?.[1];
const originOf = (address: string) =>
  getOriginURL(address.slice(address.indexOf('/', 'http://'.length)), PORT);

let warn: jest.SpyInstance;

beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

async function started() {
  const manager = newManager();
  await manager.configure({});
  await manager.enableBridgeServer(PORT);
  return manager;
}

describe('REQ-26: an MP4 address is routed through the core', () => {
  it('26.1 an .mp4 address gets a core address with the secret', async () => {
    const manager = await started();
    const secret = await mock.rustSecret.mock.results[0]!.value;
    const address = manager.reverseProxyURL('https://h.example/v.mp4');

    expect(address).toContain(`127.0.0.1:${PORT}/v.mp4`);
    expect(secretOf(address)).toBe(secret);
    expect(originOf(address)).toBe('https://h.example/v.mp4');
    expect(warn).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it.each([
    ['https://h.example/V.M4V', 'https://h.example/V.M4V'],
    ['https://h.example/v.mp4?x=1', 'https://h.example/v.mp4?x=1'],
    ['https://h.example/v.mp4#t=5', 'https://h.example/v.mp4'],
    ['https://h.example/v.mp4?x=1#t=5', 'https://h.example/v.mp4?x=1'],
  ])(
    '26.2 %s: a core address that keeps the query and drops the fragment',
    async (given, origin) => {
      const manager = await started();
      const address = manager.reverseProxyURL(given);

      expect(address).toContain(`127.0.0.1:${PORT}/`);
      expect(originOf(address)).toBe(origin);
      manager.disableBridgeServer();
    }
  );

  it.each([
    ['https://h.example/v.ts', 'UNSUPPORTED_URL'],
    ['ftp://h.example/v.mp4', 'INVALID_URL'],
    ['', 'INVALID_URL'],
  ] as const)(
    '26.3 %j is refused with %s: the address comes back unchanged with one warning',
    async (given, code) => {
      const manager = await started();

      expect(manager.reverseProxyURL(given)).toBe(given);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(FALLBACK_WARNINGS[code]);
      manager.disableBridgeServer();
    }
  );

  it('26.4 before the core started: the address comes back with one SERVER_NOT_STARTED warning, no throw', async () => {
    const manager = newManager();
    await manager.configure({});

    expect(() =>
      manager.reverseProxyURL('https://h.example/v.mp4')
    ).not.toThrow();
    expect(manager.reverseProxyURL('https://h.example/v.mp4')).toBe(
      'https://h.example/v.mp4'
    );
    expect(warn).toHaveBeenCalledWith(FALLBACK_WARNINGS.SERVER_NOT_STARTED);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('26.4 after the background stopped the server: APP_BACKGROUNDED, no throw', async () => {
    const manager = await started();
    manager.disableBridgeServer('backgrounded');
    warn.mockClear();

    expect(manager.reverseProxyURL('https://h.example/v.mp4')).toBe(
      'https://h.example/v.mp4'
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(FALLBACK_WARNINGS.APP_BACKGROUNDED);
  });

  it('26.5 on the JavaScript proxy an MP4 address is refused as before', async () => {
    // never configured: the manager serves with the JavaScript proxy
    const manager = newManager();
    await manager.enableBridgeServer(PORT);
    warn.mockClear();

    expect(manager.reverseProxyURL('https://h.example/v.mp4')).toBe(
      'https://h.example/v.mp4'
    );
    expect(warn).toHaveBeenCalledWith(FALLBACK_WARNINGS.UNSUPPORTED_URL);
    manager.disableBridgeServer();
  });

  it.each([
    'https://h.example/v.mp4',
    'https://h.example/v.mp4?x=1',
    'https://h.example/v.mp4#t=5',
  ])(
    '26.6 %s: recognised when the URL class gives a pathname ending in a slash',
    async (given) => {
      const manager = await started();
      const RealURL = (global as unknown as { URL: typeof URL }).URL;
      // Bare React Native: the constructor appends a slash to the pathname.
      class SlashURL extends RealURL {
        constructor(...args: ConstructorParameters<typeof URL>) {
          super(...args);
          const path = this.pathname;
          Object.defineProperty(this, 'pathname', {
            get: () => (path.endsWith('/') ? path : `${path}/`),
          });
        }
      }
      (global as any).URL = SlashURL;
      let address: string;
      try {
        address = manager.reverseProxyURL(given);
      } finally {
        (global as any).URL = RealURL;
      }

      expect(address).toContain(`127.0.0.1:${PORT}/`);
      expect(warn).not.toHaveBeenCalled();
      manager.disableBridgeServer();
    }
  );
});
