/**
 * An option the Rust core cannot honour is refused at `configure` with
 * OPTION_REMOVED, naming the field and the migration guide (REQ-18).
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const PORT = 50322;
const GUIDE = 'docs/migration-rust-core.md';

const newManager = () => new CacheManager('core-removed-options', true);

async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

const delegate = { didEvictHandler: async () => {} };

describe('REQ-18: removed options', () => {
  it('18.1 a delegate is rejected with OPTION_REMOVED naming it and the guide', async () => {
    const error = await rejection(newManager().configure({ delegate }));

    expect(error.code).toBe('OPTION_REMOVED');
    expect(error.field).toBe('delegate');
    expect(error.migration).toBe(GUIDE);
    expect(error.message).toContain('delegate');
    expect(error.message).toContain(GUIDE);
  });

  it.each([
    ['urlKeyExtractor', (url: string) => url],
    ['onAccess', () => {}],
    ['onEvict', () => {}],
  ])('18.2 %s is rejected with its own field name', async (name, value) => {
    const error = await rejection(
      newManager().configure({ [name]: value } as any)
    );

    expect(error.code).toBe('OPTION_REMOVED');
    expect(error.field).toBe(name);
    expect(error.message).toContain(name);
    expect(error.message).toContain(GUIDE);
  });

  it('18.2 a key function set the older way is refused too', async () => {
    CacheKeyPolicy.setDefaultCacheKeyPolicy({ urlKeyExtractor: (u) => u });

    const error = await rejection(newManager().configure({}));

    expect(error.code).toBe('OPTION_REMOVED');
    expect(error.field).toBe('urlKeyExtractor');
  });

  it('18.2 with legacyJsProxy true they are accepted as before', async () => {
    const manager = newManager();
    await manager.configure({
      legacyJsProxy: true,
      delegate,
      urlKeyExtractor: (url: string) => url.split('?')[0],
      onAccess: () => {},
      onEvict: () => {},
    });
    await manager.enableBridgeServer(PORT);

    expect(mock.start).toHaveBeenCalledTimes(1);
    expect(mock.rustServe).not.toHaveBeenCalled();
    expect(
      CacheKeyPolicy.getDefaultCacheKeyPolicy()?.urlKeyExtractor
    ).toBeInstanceOf(Function);
    manager.disableBridgeServer();
  });

  it('18.3 undefined is absent and is accepted', async () => {
    const manager = newManager();
    await manager.configure({
      delegate: undefined,
      urlKeyExtractor: undefined,
      onAccess: undefined,
      onEvict: undefined,
    });
    await manager.enableBridgeServer(PORT);

    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    manager.disableBridgeServer();
  });

  it.each(['delegate', 'urlKeyExtractor', 'onAccess', 'onEvict'])(
    '18.3 %s set to null is rejected',
    async (name) => {
      const error = await rejection(
        newManager().configure({ [name]: null } as any)
      );

      expect(error.code).toBe('OPTION_REMOVED');
      expect(error.field).toBe(name);
    }
  );

  it('18.4 a rejected configure leaves nothing behind; a valid one starts the core', async () => {
    const manager = newManager();
    await rejection(manager.configure({ delegate }));

    // no native call, no engine
    expect(mock.rustInit).not.toHaveBeenCalled();
    expect(mock.rustLogConfigure).not.toHaveBeenCalled();
    expect(mock.rustKeyRules).not.toHaveBeenCalled();

    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    expect(mock.rustServe).toHaveBeenCalledTimes(1);
    expect(mock.start).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    manager.disableBridgeServer();
  });
});
