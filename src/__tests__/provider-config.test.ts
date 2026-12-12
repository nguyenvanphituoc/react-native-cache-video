/**
 * The provider and its `config`: the same data is applied once however often
 * the parent writes a new object, the newest functions are the ones called, and
 * a refused configuration is never silent.
 *
 * Same stand-in for React's hooks as rust-switch.test.ts.
 */
import { resetTestHarness } from '../__mock__/harness';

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

const { CacheManagerProvider } =
  require('../Hooks/useProxyCacheProvider') as typeof import('../Hooks/useProxyCacheProvider');
const { CacheManager, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function mountProvider(initial: Record<string, unknown>) {
  const slots: Slot[] = [];
  const render = (props: Record<string, unknown>) => {
    hooks.slots = slots;
    hooks.index = 0;
    CacheManagerProvider({ children: null, ...props } as any);
    return hooks.pending.splice(0);
  };
  render(initial).forEach((run) => run());
  return {
    update: (props: Record<string, unknown>) =>
      render(props).forEach((run) => run()),
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}

class CustomPolicy {
  onAccess() {}
  onEvict() {}
  clear() {}
  removeEntry() {}
  get dataSource() {
    return {};
  }
  set dataSource(_value: unknown) {}
}

describe('<CacheManagerProvider config>', () => {
  let configure: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    configure = jest.spyOn(CacheManager.prototype, 'configure');
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    configure.mockRestore();
    warn.mockRestore();
  });

  it('applies the same data once, though the parent writes a new object each time', async () => {
    const view = mountProvider({ config: { cache: { maxVideos: 3 } } });
    await flush();
    view.update({ config: { cache: { maxVideos: 3 } } });
    view.update({ config: { cache: { maxVideos: 3 } } });
    await flush();

    expect(configure).toHaveBeenCalledTimes(1);

    view.update({ config: { cache: { maxVideos: 4 } } });
    await flush();

    expect(configure).toHaveBeenCalledTimes(2);
    view.unmount();
  });

  it('calls the newest functions without applying the configuration again', async () => {
    const first = jest.fn();
    const second = jest.fn();
    const view = mountProvider({
      config: { logging: { level: 'info', onLog: first } },
    });
    await flush();
    view.update({ config: { logging: { level: 'info', onLog: second } } });
    await flush();

    expect(configure).toHaveBeenCalledTimes(1);
    const given = configure.mock.calls[0]![0];
    const event = { ts: 1, level: 'info', event: 'e', module: 'm' };
    given.logging.onLog(event);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(event);
    view.unmount();
  });

  it('says why a config was refused when the app gave no onConfigError', async () => {
    const view = mountProvider({ config: { cache: { maxVideos: 0 } } });
    await flush();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('CONFIG_INVALID');
    view.unmount();
  });

  it('says why a custom cachePolicy was refused, with no config and no handler', async () => {
    const view = mountProvider({ cachePolicy: new CustomPolicy() });
    await flush();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('OPTION_REMOVED');
    view.unmount();
  });

  it('gives the refusal to onConfigError and does not warn when there is one', async () => {
    const onConfigError = jest.fn();
    const view = mountProvider({
      config: { cache: { maxVideos: 0 } },
      onConfigError,
    });
    await flush();

    expect(onConfigError).toHaveBeenCalledTimes(1);
    expect(onConfigError.mock.calls[0]![0].code).toBe('CONFIG_INVALID');
    expect(warn).not.toHaveBeenCalled();
    view.unmount();
  });
});
