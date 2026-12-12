/**
 * The `rustPlayback` option: the Rust core serves only when it is on and no
 * `urlKeyExtractor` is set; otherwise the JavaScript proxy serves as before.
 *
 * The repo has no React renderer, so the provider function is called with a
 * minimal stand-in for React's hooks: one slot list per mounted provider,
 * effects run when their deps change, cleanups run before that and on unmount.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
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
const { CacheManager, subscribeServerState, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');
const { reverseProxyURL } =
  require('../Utils/util') as typeof import('../Utils/util');

const rustServe = NativeProxyMock.rustServe as jest.Mock;
const rustStop = NativeProxyMock.rustStop as jest.Mock;
const jsStart = NativeProxyMock.start as jest.Mock;
const jsStop = NativeProxyMock.stop as jest.Mock;

const PORT = 50123;
const VIDEO = 'https://cdn.example.com/hls/index.m3u8?token=t';

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** One `<CacheManagerProvider>`: rendered, with its effects still to run. */
function renderProvider(props: {
  rustPlayback?: boolean;
  config?: { legacyJsProxy: boolean };
}) {
  const slots: Slot[] = [];
  let effects: Array<() => void> = [];
  const render = (next = props) => {
    hooks.slots = slots;
    hooks.index = 0;
    const element = CacheManagerProvider({ children: null, ...next }) as any;
    effects = hooks.pending.splice(0);
    return element.props.value.cacheManager as InstanceType<
      typeof CacheManager
    >;
  };
  const commit = () => effects.splice(0).forEach((run) => run());
  const manager = render();
  const unmount = () => slots.forEach((slot) => slot.cleanup?.());
  const update = (next: typeof props) => {
    render(next);
    commit();
  };
  return { manager, commit, update, unmount };
}

function mount(props: {
  rustPlayback?: boolean;
  config?: { legacyJsProxy: boolean };
}) {
  const provider = renderProvider(props);
  provider.commit();
  return provider;
}

const originalServe = rustServe.getMockImplementation()!;

describe('rustPlayback', () => {
  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    jsStart.mockImplementation((port: number) => Promise.resolve(port));
    rustServe.mockImplementation(originalServe);
    rustStop.mockImplementation(() => {});
    jsStop.mockImplementation(() => {});
  });

  it('on, with no extractor: starts the core and keeps the address form', async () => {
    const { manager } = mount({ rustPlayback: true });
    await flush();

    expect(rustServe).toHaveBeenCalledTimes(1);
    const [port, folder, denylist] = rustServe.mock.calls[0];
    expect(folder).toBe(manager.cacheFolder);
    expect(denylist).toBe('Expires\nSignature\nKey-Pair-Id\nPolicy\ntoken\n');
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'ready', port });
    const secret = await NativeProxyMock.rustSecret();
    expect(manager.reverseProxyURL(VIDEO)).toBe(
      reverseProxyURL(VIDEO, port, secret)
    );
    expect(NativeProxyMock.__contractViolations).toEqual([]);
  });

  it('hands the configured denylist to the core', async () => {
    CacheKeyPolicy.setDefaultCacheKeyPolicy({ denylistParams: ['sig', 'e'] });
    const manager = new CacheManager('rust-switch-test', true);
    manager.rustPlayback = true;

    await manager.enableBridgeServer(PORT);

    expect(rustServe).toHaveBeenCalledWith(
      PORT,
      manager.cacheFolder,
      'sig\ne\n'
    );
  });

  it.each([
    // with no props at all the core serves (REQ-16.6, core-default.test.ts):
    // the JavaScript proxy is asked for with the legacy flag
    ['legacyJsProxy', { config: { legacyJsProxy: true } }],
    ['false', { rustPlayback: false }],
  ])('%s: the JavaScript proxy serves', async (_name, props) => {
    const { manager } = mount(props);
    await flush();

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
    expect(rustStop).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('ready');
  });

  it('on with a urlKeyExtractor: the JavaScript proxy serves', async () => {
    CacheKeyPolicy.setDefaultCacheKeyPolicy({
      urlKeyExtractor: (url) => url,
    });

    const { manager } = mount({ rustPlayback: true });
    await flush();

    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(rustServe).not.toHaveBeenCalled();
    expect(manager.serverState.status).toBe('ready');
  });

  it('toggled with a remount: one server runs and readiness follows it', async () => {
    const seen: string[] = [];
    subscribeServerState(({ status }) => seen.push(status));
    const running = { rust: false, js: false };
    rustServe.mockImplementation((port: number) => {
      running.rust = true;
      return Promise.resolve(port);
    });
    jsStart.mockImplementation((port: number) => {
      running.js = true;
      return Promise.resolve(port);
    });
    rustStop.mockImplementation(() => {
      running.rust = false;
    });
    jsStop.mockImplementation(() => {
      running.js = false;
    });

    let provider = mount({ rustPlayback: false });
    await flush();
    expect(running).toEqual({ rust: false, js: true });

    for (const rustPlayback of [true, false, true]) {
      seen.length = 0;
      // A new key: React renders the new provider, cleans up the old one,
      // then runs the new effects.
      const next = renderProvider({ rustPlayback });
      provider.unmount();
      next.commit();
      provider = next;
      await flush();

      expect(running).toEqual({ rust: rustPlayback, js: !rustPlayback });
      expect(seen[seen.length - 1]).toBe('ready');
      expect(seen).toContain('idle');
      expect(provider.manager.serverState.status).toBe('ready');
    }

    provider.unmount();
    expect(running).toEqual({ rust: false, js: false });
  });

  it('changed without a remount: the other server takes over', async () => {
    const provider = mount({ rustPlayback: true });
    await flush();
    rustStop.mockClear();

    provider.update({ rustPlayback: false });
    await flush();

    expect(rustStop).toHaveBeenCalled();
    expect(jsStart).toHaveBeenCalledTimes(1);
    expect(provider.manager.serverState.status).toBe('ready');
  });

  it('stops the core when the app goes to the background', async () => {
    const manager = new CacheManager('rust-switch-test', true);
    manager.rustPlayback = true;
    await manager.enableBridgeServer(PORT);
    rustStop.mockClear();
    jsStop.mockClear();

    manager.disableBridgeServer('backgrounded');

    expect(rustStop).toHaveBeenCalledTimes(1);
    expect(jsStop).not.toHaveBeenCalled();
    expect(manager.serverState).toEqual({ status: 'idle', port: null });
  });

  it('on in an app built without the core: failed, and the origin address plays', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    NativeProxyMock.__setRustCoreMissing();

    const { manager } = mount({ rustPlayback: true });
    await flush();
    await flush();

    expect(manager.serverState).toEqual({ status: 'failed', port: null });
    expect(rustServe).toHaveBeenCalledTimes(3);
    expect(jsStart).not.toHaveBeenCalled();
    expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('SERVER_START_FAILED')
    );
    warn.mockRestore();
  });
});
