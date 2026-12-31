/** core-default — REQ-16.6 the provider default. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

// The repo has no React renderer: the provider function is called with a
// minimal stand-in for React's hooks (as rust-switch.test.ts does).
type Slot = { state?: unknown; deps?: unknown[]; cleanup?: () => void };
const hooks = {
  slots: [] as Slot[],
  index: 0,
  pending: [] as Array<() => void>,
};

jest.mock('react', () => {
  const actual = jest.requireActual('react');
  const next = (): number => hooks.index++;
  return {
    ...actual,
    useState: (initial: unknown) => {
      const i = next();
      if (!hooks.slots[i]) {
        hooks.slots[i] = {
          state: typeof initial === 'function' ? initial() : initial,
        };
      }
      return [hooks.slots[i]!.state, () => {}];
    },
    useEffect: (effect: () => any, deps: unknown[]) => {
      const i = next();
      const slot = (hooks.slots[i] ??= {});
      if (!slot.deps || deps.some((d, k) => !Object.is(d, slot.deps![k]))) {
        slot.deps = deps;
        hooks.pending.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect() ?? undefined;
        });
      }
    },
  };
});

jest.mock('../Hooks/useIsForeground', () => ({ useIsForeground: () => true }));

const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const jsStart = mock.start as jest.Mock;
const rustServe = mock.rustServe as jest.Mock;

const originalServe = rustServe.getMockImplementation()!;

beforeEach(() => {
  resetTestHarness();
  rustServe.mockImplementation(originalServe);
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

describe('REQ-16.6: the provider default', () => {
  const { CacheManagerProvider } =
    require('../Hooks/useProxyCacheProvider') as typeof import('../Hooks/useProxyCacheProvider');
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  function mount(props: Record<string, unknown> = {}) {
    hooks.slots = [];
    hooks.index = 0;
    hooks.pending = [];
    const element = CacheManagerProvider({ children: null, ...props }) as any;
    hooks.pending.splice(0).forEach((run) => run());
    return element.props.value.cacheManager as InstanceType<
      typeof CacheManager
    >;
  }

  beforeEach(() => {
    jsStart.mockImplementation((port: number) => Promise.resolve(port));
  });

  it('16.6 a provider with no props serves through the core, and the JS proxy does not', async () => {
    const manager = mount();
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('ready');
    // the owner it reports is the core's index, not the JavaScript registry
    expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
    expect(mock.__rustIndex()).not.toBeNull();
    expect(manager.reverseProxyURL('https://h.example/v.mp4')).toContain(
      '__rncv_secret='
    );
  });

  const indexStartArgs = () => mock.rustIndexStart.mock.calls[0]!;

  it.each([
    ['maxVideos 5 bounds the core to 5 videos', { maxVideos: 5 }, 1, 5],
    ['maxBytes gives the core its byte limit', { maxBytes: 2048 }, 2, 2048],
    ['no cache section gives no limit', undefined, 0, 1],
  ])('16.7 %s', async (_name, cache, policy, capacity) => {
    mount({ config: { cache } });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
    expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
    expect(indexStartArgs()[1]).toBe(policy);
    expect(indexStartArgs()[2]).toBe(capacity);
  });
});
