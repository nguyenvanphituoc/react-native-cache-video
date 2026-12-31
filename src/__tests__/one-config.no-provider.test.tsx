/** one-config — REQ-27: with no provider the origin plays, warned once. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

// The repo has no React renderer: the provider and the hooks are called with a
// stand-in for React's hooks; what a hook sets is recorded. `context` is what
// `useContext` answers: the context's default with no provider above.
const mockReact = {
  effects: [] as Array<() => unknown>,
  sets: [] as unknown[],
  context: undefined as unknown,
};

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useState: (initial: any) => {
    const sets = mockReact.sets;
    return [
      typeof initial === 'function' ? initial() : initial,
      (value: unknown) => sets.push(value),
    ];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (fn: unknown) => fn,
  useMemo: (make: () => unknown) => make(),
  useEffect: (effect: () => unknown) => {
    mockReact.effects.push(effect);
  },
  useContext: () => mockReact.context,
}));

jest.mock('../Hooks/useIsForeground', () => ({ useIsForeground: () => true }));

const {
  CacheManagerContext,
  CacheManagerProvider,
  useAsyncCache,
  usePrefetch,
  useProxyCacheManager,
} = require('../index') as typeof import('../index');
const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const { FALLBACK_WARNINGS, THRESH_HOLD_TIMEOUT } =
  require('../Utils/constants') as typeof import('../Utils/constants');

const mock = NativeProxyMock as any;
const HLS = 'https://cdn.example.com/v/index.m3u8';
const MP4 = 'https://cdn.example.com/v/movie.mp4';
const LOOPBACK = expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/.*m3u8/);
const MISSING = [[FALLBACK_WARNINGS.PROVIDER_MISSING]];

const noProvider = () => (CacheManagerContext as any)._currentValue;
const after = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const cleanups: Array<() => void> = [];
let warn: jest.SpyInstance;

function run(effects: Array<() => unknown>) {
  for (const effect of effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      cleanups.push(cleanup as () => void);
    }
  }
}

// One component: its hooks, and what they set.
function component<T>(use: () => T) {
  mockReact.effects = [];
  mockReact.sets = [];
  const hook = use();
  const shown = mockReact.sets;
  run(mockReact.effects);
  return { hook, shown };
}

// A provider; the components made next are under it.
async function mountProvider() {
  mockReact.effects = [];
  const element = CacheManagerProvider({ children: null }) as any;
  const own = cleanups.length;
  run(mockReact.effects);
  await after(0);
  mockReact.context = element.props.value;
  return {
    unmount: () => cleanups.splice(own).forEach((cleanup) => cleanup()),
  };
}

beforeEach(() => {
  jest.useFakeTimers();
  resetTestHarness();
  __resetServerStateForTests();
  mock.__enableRustIndex();
  mockReact.context = noProvider();
  // one app run per test: nothing was said yet
  noProvider().cacheManager._state.providerMissingWarned = false;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  warn.mockRestore();
  jest.useRealTimers();
});

describe('REQ-27: no <CacheManagerProvider>', () => {
  it.each([HLS, MP4])(
    '27.1 the video hook plays the origin address of %s, with PROVIDER_MISSING',
    async (url) => {
      const view = component(useAsyncCache);

      view.hook.setVideoPlayUrlBy(url);
      await after(THRESH_HOLD_TIMEOUT);

      expect(view.shown).toEqual([url]);
      expect(warn.mock.calls).toEqual(MISSING);
      expect(mock.rustLookup).not.toHaveBeenCalled();
      expect(mock.rustPrefetchAdd).not.toHaveBeenCalled();
      expect(mock.downloadToFile).not.toHaveBeenCalled();
    }
  );

  it('27.2 ten hooks raise exactly one warning', async () => {
    const views = Array.from({ length: 10 }, () => component(useAsyncCache));

    views.forEach((view) => view.hook.setVideoPlayUrlBy(HLS));
    await after(THRESH_HOLD_TIMEOUT);
    component(useProxyCacheManager).hook.cacheManager.reverseProxyURL(HLS);

    expect(views.map((view) => view.shown)).toEqual(Array(10).fill([HLS]));
    expect(warn.mock.calls).toEqual(MISSING);
  });

  it('27.3 usePrefetch and removal do nothing and do not throw', async () => {
    const list = component(() => usePrefetch([MP4, HLS]));
    const video = component(useAsyncCache);
    const { cacheManager } = component(useProxyCacheManager).hook;
    video.hook.setVideoPlayUrlBy(HLS);
    await after(THRESH_HOLD_TIMEOUT);

    expect(() =>
      list.hook.onViewableItemsChanged({ viewableItems: [{ index: 0 }] })
    ).not.toThrow();
    await video.hook.removeVideoFromCache(HLS);
    await cacheManager.removeCachedVideo(MP4);
    await cacheManager.clearCache();
    await cacheManager.preCacheFor(MP4);
    await cacheManager.preCacheForList([MP4, HLS]);
    await after(5000);

    // the video on screen stays: nothing was removed
    expect(video.shown).toEqual([HLS]);
    [
      'downloadToFile',
      'fsRemove',
      'rustRemoveUrl',
      'rustIndexRemove',
      'rustIndexClear',
      'rustPrefetch',
      'rustPrefetchWindow',
      'rustPrefetchAdd',
    ].forEach((name) => {
      expect([name, mock[name].mock.calls]).toEqual([name, []]);
    });
    expect(warn.mock.calls).toEqual(MISSING);
  });

  it('27.4 a provider mounted after a hook ran without one is used', async () => {
    const before = component(useAsyncCache);
    before.hook.setVideoPlayUrlBy(HLS);
    await after(THRESH_HOLD_TIMEOUT);

    await mountProvider();
    const inside = component(useAsyncCache);
    inside.hook.setVideoPlayUrlBy(HLS);
    await after(THRESH_HOLD_TIMEOUT);

    expect(before.shown).toEqual([HLS]);
    expect(inside.shown).toEqual([LOOPBACK]);
    expect(warn.mock.calls).toEqual(MISSING);
  });

  it('27.5 after the provider unmounts, hooks fall back to the origin', async () => {
    const provider = await mountProvider();
    const kept = component(useAsyncCache);
    provider.unmount();

    // a call that outlived the provider, and a component rendered without it
    kept.hook.setVideoPlayUrlBy(HLS);
    mockReact.context = noProvider();
    const fresh = component(useAsyncCache);
    fresh.hook.setVideoPlayUrlBy(HLS);
    await after(2000 + THRESH_HOLD_TIMEOUT);

    expect(kept.shown).toEqual([HLS]);
    expect(fresh.shown).toEqual([HLS]);
  });
});
