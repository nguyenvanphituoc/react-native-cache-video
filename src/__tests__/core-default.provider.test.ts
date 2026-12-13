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

  it('16.6 a cachePolicy with no config does not bring the JS proxy back', async () => {
    mount({ cachePolicy: {} });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
  });

  it('16.6 legacyJsProxy keeps the JS proxy reachable', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mount({ config: { legacyJsProxy: true } });
    await flush();

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
  });

  it('16.6 rustPlayback false keeps the older JS path', async () => {
    mount({ rustPlayback: false });
    await flush();

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
  });

  const { LFUPolicy, LFUSizePolicy, FreePolicy } =
    require('../index') as typeof import('../index');
  const indexStartArgs = () => mock.rustIndexStart.mock.calls[0]!;

  it('16.7 LFUPolicy(5) as cachePolicy bounds the core to 5 videos', async () => {
    mount({ cachePolicy: new LFUPolicy(5) });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
    expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
    expect(indexStartArgs()[1]).toBe(1);
    expect(indexStartArgs()[2]).toBe(5);
  });

  it('16.8 LFUSizePolicy gives the core its byte limit', async () => {
    mount({ cachePolicy: new LFUSizePolicy(2) });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(indexStartArgs()[1]).toBe(2);
    expect(indexStartArgs()[2]).toBe(2 * 1024 * 1024);
  });

  it('16.8 FreePolicy gives no limit and says so in one log line', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    mount({ cachePolicy: new FreePolicy() });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(indexStartArgs()[1]).toBe(0);
    const lines = log.mock.calls.filter((call) =>
      String(call[0]).includes('FreePolicy')
    );
    expect(lines).toHaveLength(1);
  });

  it('16.9 a custom policy class is refused with OPTION_REMOVED and nothing starts', async () => {
    class MyPolicy {
      get dataSource() {
        return undefined;
      }
      set dataSource(_value: unknown) {}
      clear() {}
      removeEntry() {}
      onAccess() {}
      onEvict() {}
    }
    const errors: any[] = [];
    mount({
      cachePolicy: new MyPolicy(),
      onConfigError: (error: unknown) => errors.push(error),
    });
    await flush();

    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe('OPTION_REMOVED');
    expect(errors[0].field).toBe('cachePolicy');
    expect(errors[0].message).toContain('docs/migration-rust-core.md');
    expect(rustServe).not.toHaveBeenCalled();
    expect(jsStart).not.toHaveBeenCalled();
    expect(mock.rustIndexStart).not.toHaveBeenCalled();
  });

  it('16.9 a custom policy with legacyJsProxy keeps the JS proxy', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    class MyPolicy {
      get dataSource() {
        return undefined;
      }
      set dataSource(_value: unknown) {}
      clear() {}
      removeEntry() {}
      onAccess() {}
      onEvict() {}
    }
    mount({
      cachePolicy: new MyPolicy(),
      config: { legacyJsProxy: true },
    });
    await flush();

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
  });
});
