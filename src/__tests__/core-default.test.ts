/**
 * The Rust core is the engine `configure` picks unless `legacyJsProxy` is set,
 * and a core that cannot run is an error with a stable code, never a silent
 * fall back to the JavaScript proxy (REQ-16, REQ-17).
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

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
const PORT = 50321;
const jsStart = mock.start as jest.Mock;
const rustServe = mock.rustServe as jest.Mock;

const newManager = () => new CacheManager('core-default-test', true);

/** Resolves with the error a promise rejects with. */
async function rejection(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected a rejection');
}

const originalServe = rustServe.getMockImplementation()!;

beforeEach(() => {
  resetTestHarness();
  rustServe.mockImplementation(originalServe);
  __resetServerStateForTests();
  CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  mock.__enableRustIndex();
  jest.restoreAllMocks();
});

describe('REQ-16: the default engine', () => {
  it('16.1 configure with no legacyJsProxy: the core serves and the JS proxy does not', async () => {
    const manager = newManager();
    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    manager.disableBridgeServer();
  });

  it('16.2 legacyJsProxy true runs the JS proxy with a deprecation warning in the log', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const events: any[] = [];
    const manager = newManager();
    await manager.configure({
      legacyJsProxy: true,
      logging: { onLog: (event) => events.push(event) },
    });
    await manager.enableBridgeServer(PORT);

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('deprecated'));
    expect(events).toEqual([
      expect.objectContaining({
        level: 'warn',
        event: 'legacy_js_proxy_deprecated',
      }),
    ]);
    manager.disableBridgeServer();
  });

  it('16.2 legacyJsProxy false is the default: the core serves, no warning', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const manager = newManager();
    await manager.configure({ legacyJsProxy: false });
    await manager.enableBridgeServer(PORT);

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(jsStart).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    manager.disableBridgeServer();
  });

  it.each([['yes'], [null], [1]])(
    '16.3 legacyJsProxy %p is refused with a config error naming the field',
    async (value) => {
      const manager = newManager();
      const error = await rejection(
        manager.configure({ legacyJsProxy: value as any })
      );

      expect(error.code).toBe('CONFIG_INVALID');
      expect(error.field).toBe('legacyJsProxy');
      expect(error.message).toContain('legacyJsProxy');
      // nothing was chosen: no engine runs
      expect(mock.rustInit).not.toHaveBeenCalled();
    }
  );

  it('16.4 a second configure with another flag is refused while the first engine runs', async () => {
    const manager = newManager();
    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    const error = await rejection(manager.configure({ legacyJsProxy: true }));
    expect(error.code).toBe('ENGINE_CONFLICT');
    expect(manager.serverState.status).toBe('ready');
    expect(jsStart).not.toHaveBeenCalled();

    // once the engine is stopped the other one can be chosen
    manager.disableBridgeServer();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    await manager.configure({ legacyJsProxy: true });
    await manager.enableBridgeServer(PORT);
    expect(jsStart).toHaveBeenCalledTimes(1);
    manager.disableBridgeServer();
  });

  it('16.5 the core fails to start with the flag off: the error is reported, the JS proxy is not started', async () => {
    const failed = recordEvents('RNCV_CORE_ERROR');
    rustServe.mockImplementation(() =>
      Promise.reject(
        Object.assign(new Error('bind'), { code: 'RUST_START_FAILED' })
      )
    );
    const manager = newManager();
    await manager.configure({});

    const error = await rejection(manager.enableBridgeServer(PORT));

    expect(error.code).toBe('RUST_START_FAILED');
    expect(manager.serverState).toEqual({
      status: 'failed',
      port: null,
      error: { code: 'RUST_START_FAILED', message: 'bind' },
    });
    expect(jsStart).not.toHaveBeenCalled();
    expect(failed.events).toEqual([
      { code: 'RUST_START_FAILED', message: 'bind' },
    ]);
    failed.stop();
  });

  it('16.5 a core whose index does not start is an error, not the JS registry', async () => {
    mock.__setRustIndexUnwritable();
    const manager = newManager();
    await manager.configure({});

    const error = await rejection(manager.enableBridgeServer(PORT));

    expect(error.code).toBe('CORE_INIT_FAILED');
    expect(error.message).toContain('unwritable');
    expect(manager.serverState.status).toBe('failed');
    expect(jsStart).not.toHaveBeenCalled();
  });
});

describe('REQ-17: a missing core', () => {
  it('17.1 the library is absent: configure rejects CORE_MISSING and the app is told', async () => {
    const told = recordEvents('RNCV_CORE_ERROR');
    mock.__setRustCoreMissing();
    const manager = newManager();

    const error = await rejection(manager.configure({}));

    expect(error.code).toBe('CORE_MISSING');
    expect(told.events).toEqual([
      expect.objectContaining({ code: 'CORE_MISSING' }),
    ]);
    told.stop();
  });

  it('17.2 the library is there and init fails: CORE_INIT_FAILED, never a start', async () => {
    mock.__setRustInitFails();
    const manager = newManager();

    const error = await rejection(manager.configure({}));

    expect(error.code).toBe('CORE_INIT_FAILED');
    expect(rustServe).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('idle');
  });

  it('17.2 a binary with no rustInit method is CORE_MISSING', async () => {
    mock.rustInit.mockImplementationOnce(() => {
      throw new TypeError('rustInit is not a function');
    });
    const error = await rejection(newManager().configure({}));
    expect(error.code).toBe('CORE_MISSING');
  });

  it('17.4 the library is added after a failed start: the next configure starts the core', async () => {
    mock.__setRustCoreMissing();
    const manager = newManager();
    await rejection(manager.configure({}));

    mock.__setRustCoreMissing(false);
    await manager.configure({});
    await manager.enableBridgeServer(PORT);

    expect(rustServe).toHaveBeenCalledTimes(1);
    expect(manager.serverState).toEqual({ status: 'ready', port: PORT });
    manager.disableBridgeServer();
  });

  it('17.5 the library is absent and legacyJsProxy is false: no JS proxy is started', async () => {
    mock.__setRustCoreMissing();
    const manager = newManager();
    await rejection(manager.configure({}));

    const error = await rejection(manager.enableBridgeServer(PORT));

    expect(error.code).toBe('CORE_MISSING');
    expect(manager.serverState).toEqual({
      status: 'failed',
      port: null,
      error: expect.objectContaining({ code: 'CORE_MISSING' }),
    });
    expect(jsStart).not.toHaveBeenCalled();
    expect(rustServe).not.toHaveBeenCalled();
  });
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
