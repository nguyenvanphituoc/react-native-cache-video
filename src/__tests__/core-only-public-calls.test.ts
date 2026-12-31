/** core-only — REQ-24: hooks and public calls keep their names, through the core. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

// The repo has no React renderer: the provider and the hooks are called with a
// minimal stand-in for React's hooks, one component each.
const mockReact = {
  effects: [] as Array<() => unknown>,
  context: undefined as unknown,
};

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useState: (initial: any) => [
    typeof initial === 'function' ? initial() : initial,
    () => {},
  ],
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useEffect: (effect: () => unknown) => {
    mockReact.effects.push(effect);
  },
  useContext: () => mockReact.context,
}));

jest.mock('../Hooks/useIsForeground', () => ({ useIsForeground: () => true }));

const { CacheManagerProvider, useProxyCacheManager, usePrefetch } =
  require('../index') as typeof import('../index');
const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const { FALLBACK_WARNINGS } =
  require('../Utils/constants') as typeof import('../Utils/constants');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const windows = () =>
  mock.rustPrefetchWindow.mock.calls.map((call: [string]) =>
    JSON.parse(call[0])
  );
// a query and a fragment: the address must arrive as it was written
const A = 'https://cdn.example.com/a.mp4?sig=A%2Fb&e=1#t=2';
const B = 'https://cdn.example.com/b.m3u8?token=x y';
const C = 'https://cdn.example.com/c.mov';
const LIST = [0, 1, 2, 3, 4].map((i) => `https://cdn.example.com/${i}.mp4`);

async function settle() {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

const cleanups: Array<() => void> = [];

// A provider with one component under it, which renders `component`.
async function mount<T>(
  component: () => T,
  props: Record<string, unknown> = {}
) {
  mockReact.effects = [];
  const element = CacheManagerProvider({ children: null, ...props }) as any;
  const parent = mockReact.effects;
  mockReact.context = element.props.value;
  mockReact.effects = [];
  const hook = component();
  // as React: a child's effects run before its parent's
  for (const effect of [...mockReact.effects, ...parent]) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      cleanups.push(cleanup as () => void);
    }
  }
  await settle();
  return { hook, manager: element.props.value.cacheManager };
}

beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

describe('REQ-24: the public names reach the core', () => {
  it('24.1 usePrefetch, setActiveWindow, preCacheFor, getCachedFileAsync, removeCachedVideo and clearCache reach the core with the address unchanged', async () => {
    const { hook, manager } = await mount(() => ({
      prefetch: usePrefetch([A, B]),
      shared: useProxyCacheManager(),
    }));
    expect(hook.shared.cacheManager).toBe(manager);

    hook.prefetch.onViewableItemsChanged({ viewableItems: [{ index: 0 }] });
    await settle();
    expect(windows()).toEqual([[A, B]]);

    manager.setActiveWindow([C], 0);
    await settle();
    expect(windows()).toEqual([[A, B], [C]]);

    await manager.preCacheFor(A);
    expect(mock.rustPrefetchAdd.mock.calls).toEqual([[JSON.stringify([A])]]);

    mock.__setRustCached(A, 10);
    expect(await manager.getCachedFileAsync(A)).toContain(
      'react-native-cache-video-'
    );
    expect(mock.rustLookup).toHaveBeenLastCalledWith(A);

    await manager.removeCachedVideo(A);
    expect(mock.rustRemoveUrl.mock.calls).toEqual([[A]]);
    expect(await manager.getCachedFileAsync(A)).toBeUndefined();

    await manager.clearCache();
    await settle();
    expect(mock.rustIndexClear).toHaveBeenCalledTimes(1);
    expect(windows()[windows().length - 1]).toEqual([]);
  });

  it('24.2 a window at the first and the last index is sent nearest first and stays in range', async () => {
    const { manager } = await mount(useProxyCacheManager);
    const at = (...indexes: number[]) => indexes.map((i) => LIST[i]);

    manager.setActiveWindow(LIST, 0);
    manager.setActiveWindow(LIST, LIST.length - 1);
    manager.setActiveWindow(LIST, 2);
    manager.setActiveWindow(LIST, -7);
    manager.setActiveWindow(LIST, 99);
    await settle();

    expect(windows()).toEqual([
      at(0, 1, 2),
      at(4, 3),
      at(2, 1, 3, 4),
      at(0, 1, 2),
      at(4, 3),
    ]);
  });

  it('24.3 removeCachedVideo with an empty string or undefined rejects and removes nothing', async () => {
    const { manager } = await mount(useProxyCacheManager);
    mock.__setRustCached(C, 10);

    for (const url of ['', undefined]) {
      await expect(manager.removeCachedVideo(url as any)).rejects.toMatchObject(
        { code: 'INVALID_ARGUMENT' }
      );
    }

    expect(mock.rustRemoveUrl).not.toHaveBeenCalled();
    expect(mock.rustIndexClear).not.toHaveBeenCalled();
    expect(await manager.getCachedFileAsync(C)).toBeDefined();
  });

  it('24.4 the same list twice with the same index does not restart the window', async () => {
    const { manager } = await mount(useProxyCacheManager);

    manager.setActiveWindow(LIST, 1);
    await settle();
    manager.setActiveWindow([...LIST], 1);
    await settle();

    expect(mock.rustPrefetchWindow).toHaveBeenCalledTimes(1);
  });

  it('24.5 the core is missing from the app: the calls fall back to the origin with CORE_MISSING', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const refused = jest.fn();
    mock.__setRustCoreMissing();
    const { manager } = await mount(useProxyCacheManager, {
      onConfigError: refused,
    });
    expect(refused).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CORE_MISSING' })
    );
    warn.mockClear();

    expect(await manager.playableUrlFor(B)).toBe(B);
    expect(manager.reverseProxyURL(B)).toBe(B);
    expect(await manager.getCachedFileAsync(C)).toBeUndefined();
    await manager.preCacheFor(C);

    expect(warn.mock.calls).toEqual(
      Array(4).fill([FALLBACK_WARNINGS.CORE_MISSING])
    );
    await expect(manager.removeCachedVideo(C)).rejects.toMatchObject({
      code: 'CORE_MISSING',
    });
    expect(mock.start).not.toHaveBeenCalled();
    expect(mock.downloadToFile).not.toHaveBeenCalled();
  });
});
