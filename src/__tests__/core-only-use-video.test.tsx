/** core-only — REQ-25: the video hook waits at most 2 s for the server. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

// The repo has no React renderer: the provider and the hook are called with a
// minimal stand-in for React's hooks; what the hook sets is recorded.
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
  useEffect: (effect: () => unknown) => {
    mockReact.effects.push(effect);
  },
  useContext: () => mockReact.context,
}));

jest.mock('../Hooks/useIsForeground', () => ({ useIsForeground: () => true }));

const { CacheManagerProvider, useAsyncCache } =
  require('../index') as typeof import('../index');
const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const { FALLBACK_WARNINGS, THRESH_HOLD_TIMEOUT } =
  require('../Utils/constants') as typeof import('../Utils/constants');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const rustServe = mock.rustServe as jest.Mock;
const serve = rustServe.getMockImplementation()!;
const HLS = 'https://cdn.example.com/v/index.m3u8';
const UNSUPPORTED = 'https://cdn.example.com/v/movie.webm';
const LOOPBACK = expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/.*m3u8/);

const after = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const cleanups: Array<() => void> = [];

function run(effects: Array<() => unknown>, into: Array<() => void>) {
  for (const effect of effects) {
    const cleanup = effect();
    if (typeof cleanup === 'function') {
      into.push(cleanup as () => void);
    }
  }
}

// A provider with one component under it, which uses the video hook.
async function mount() {
  mockReact.effects = [];
  mockReact.sets = [];
  const element = CacheManagerProvider({ children: null }) as any;
  const parent = mockReact.effects;
  mockReact.context = element.props.value;
  mockReact.effects = [];
  mockReact.sets = [];
  const renderHook = useAsyncCache;
  const hook = renderHook();
  const own: Array<() => void> = [];
  // as React: a child's effects run before its parent's
  run(mockReact.effects, own);
  run(parent, cleanups);
  cleanups.push(...own);
  await after(0);
  return {
    hook,
    manager: element.props.value.cacheManager,
    shown: mockReact.sets,
    unmount: () => own.forEach((cleanup) => cleanup()),
  };
}

// The server that binds after `ms`.
const readyAfter = (ms: number) =>
  rustServe.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => setTimeout(() => resolve(serve(...args)), ms))
  );

beforeEach(() => {
  jest.useFakeTimers();
  resetTestHarness();
  rustServe.mockImplementation(serve);
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  jest.useRealTimers();
});

describe('REQ-25: the video hook and the server', () => {
  it('25.1 a ready server and an HLS address: the hook returns the loopback address', async () => {
    const view = await mount();
    expect(view.manager.serverState.status).toBe('ready');

    view.hook.setVideoPlayUrlBy(HLS);
    await after(THRESH_HOLD_TIMEOUT);

    expect(view.shown).toEqual([LOOPBACK]);
  });

  it('25.2 a server ready at 1,999 ms: the loopback address plays', async () => {
    readyAfter(1999);
    const view = await mount();

    view.hook.setVideoPlayUrlBy(HLS);
    await after(1998 + THRESH_HOLD_TIMEOUT);
    await after(1);

    expect(view.shown).toEqual([LOOPBACK]);
  });

  it('25.2 a server ready at 2,001 ms: the origin plays and stays', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    readyAfter(2001);
    const view = await mount();

    view.hook.setVideoPlayUrlBy(HLS);
    await after(2000 + THRESH_HOLD_TIMEOUT);
    expect(view.shown).toEqual([HLS]);

    await after(5000);
    expect(view.manager.serverState.status).toBe('ready');
    expect(view.shown).toEqual([HLS]);
  });

  it('25.3 an unsupported address plays from the origin, with the unsupported reason', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const view = await mount();

    view.hook.setVideoPlayUrlBy(UNSUPPORTED);
    await after(THRESH_HOLD_TIMEOUT);

    expect(view.shown).toEqual([UNSUPPORTED]);
    expect(warn.mock.calls).toEqual([[FALLBACK_WARNINGS.UNSUPPORTED_URL]]);
  });

  it('25.4 the address changes while waiting: the old one is never set', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    readyAfter(1000);
    const view = await mount();

    view.hook.setVideoPlayUrlBy(HLS);
    await after(100);
    view.hook.setVideoPlayUrlBy(UNSUPPORTED);
    await after(3000);

    expect(view.shown).toEqual([UNSUPPORTED]);
  });

  it('25.4 the component unmounts while waiting: nothing is set', async () => {
    readyAfter(1000);
    const view = await mount();

    view.hook.setVideoPlayUrlBy(HLS);
    await after(100);
    view.unmount();
    await after(3000);

    expect(view.shown).toEqual([]);
  });

  it('25.5 the server fails to start: the origin plays after the failure, with one warning', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    rustServe.mockImplementation(
      () =>
        new Promise((_resolve, reject) =>
          setTimeout(() => reject(new Error('no port')), 100)
        )
    );
    const view = await mount();

    view.hook.setVideoPlayUrlBy(HLS);
    await after(50);
    expect(view.shown).toEqual([]);
    await after(1000 + THRESH_HOLD_TIMEOUT);

    expect(view.manager.serverState.status).toBe('failed');
    expect(view.shown).toEqual([HLS]);
    expect(warn.mock.calls).toEqual([[FALLBACK_WARNINGS.SERVER_START_FAILED]]);
  });
});
