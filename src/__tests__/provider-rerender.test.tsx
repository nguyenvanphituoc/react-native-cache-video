/**
 * Regression: a re-render of <CacheManagerProvider> must not stop the running
 * cache server.
 *
 * Seen on an iOS 27 simulator (Release build of example/): the app re-renders
 * the provider ~3 s after start; from then on every request to the proxy was
 * refused while the readiness state still said `ready`. Cause: the provider
 * passed `new CacheManager(...)` straight into `useRef`, so EVERY render built
 * a throwaway manager whose BridgeServer constructor (devMode) stopped the
 * live native server.
 *
 * The repo has no React renderer, so this test calls the provider function
 * itself across two renders with a minimal stand-in for React's hook state
 * (slots kept by call order, effects run when their deps change) — the same
 * contract React gives a component that stays mounted.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

type Slot = { current?: unknown; state?: unknown; deps?: unknown[] };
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
    useRef: (initial: unknown) => {
      const i = next();
      if (!hooks.slots[i]) hooks.slots[i] = { current: initial };
      return hooks.slots[i];
    },
    useState: (initial: unknown) => {
      const i = next();
      if (!hooks.slots[i]) {
        hooks.slots[i] = {
          state: typeof initial === 'function' ? initial() : initial,
        };
      }
      return [hooks.slots[i]!.state, () => {}];
    },
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => {
      const i = next();
      const prev = hooks.slots[i];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.some((d, k) => !Object.is(d, prev.deps![k]));
      if (!hooks.slots[i]) hooks.slots[i] = {};
      if (changed) {
        hooks.slots[i]!.deps = deps;
        hooks.pending.push(() => {
          effect();
        });
      }
    },
  };
});

// imported after the mock so the provider module binds to the stand-in hooks
const { CacheManagerProvider } =
  require('../Hooks/useProxyCacheProvider') as typeof import('../Hooks/useProxyCacheProvider');
const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');

const { LFUPolicy } = require('../index') as typeof import('../index');

const flush = () => new Promise((resolve) => setImmediate(resolve));

// The core is the provider's default engine (REQ-16.6); these tests are about
// the JavaScript proxy's server, so they ask for it with `legacyJsProxy`.
const LEGACY = { legacyJsProxy: true };

const render = (props: Record<string, unknown> = {}) => {
  hooks.index = 0;
  const element = CacheManagerProvider({
    children: null,
    config: LEGACY,
    ...props,
  }) as any;
  const effects = hooks.pending.splice(0);
  effects.forEach((run) => run());
  return element.props.value.cacheManager;
};

describe('CacheManagerProvider re-render', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    hooks.slots = [];
    hooks.index = 0;
    hooks.pending = [];
  });

  it('keeps the same manager and does not stop the running server', async () => {
    const stop = NativeProxyMock.stop as jest.Mock;
    const start = NativeProxyMock.start as jest.Mock;

    // Given the provider has rendered once and its server has started (a cache
    // policy is passed, as both example apps do)
    const policy = new LFUPolicy(5);
    const first = render({ cachePolicy: policy });
    await flush();
    expect(start).toHaveBeenCalledTimes(1);
    const stopsAfterStart = stop.mock.calls.length;

    // When the provider re-renders with the same props
    const second = render({ cachePolicy: policy });
    await flush();

    // Then the context still carries the same manager…
    expect(second).toBe(first);
    // …and the live native server was neither stopped nor restarted
    expect(stop).toHaveBeenCalledTimes(stopsAfterStart);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('mounts without a cachePolicy (the prop is optional) and starts the server', async () => {
    const start = NativeProxyMock.start as jest.Mock;

    // Given no cachePolicy, When the provider renders and its effects run
    expect(() => render()).not.toThrow();
    await flush();

    // Then the server still starts
    expect(start).toHaveBeenCalledTimes(1);
  });
});
