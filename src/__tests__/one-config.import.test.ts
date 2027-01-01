/** one-config — REQ-28: importing the package calls nothing native. */

// The repo has no React renderer: the provider function is called with a
// stand-in for React's hooks whose effects run at once, in order.
const mockEffects: Array<() => unknown> = [];

jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useState: (initial: any) => [
    typeof initial === 'function' ? initial() : initial,
    () => {},
  ],
  useEffect: (effect: () => unknown) => {
    mockEffects.push(effect);
  },
}));

jest.mock('../Hooks/useIsForeground', () => ({ useIsForeground: () => true }));

type Library = typeof import('../index');

const app = global as unknown as { __turboModuleProxy?: unknown };
const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A fresh app: nothing of the library is loaded. */
function freshNativeModules(): Record<string, unknown> {
  jest.resetModules();
  return require('react-native').NativeModules;
}

/** The native mock, with every lookup of it and of its members written down. */
function recordingModule(modules: Record<string, unknown>) {
  const accessed: string[] = [];
  const mock = require('../__mock__/native-cache-video-http-proxy');
  const module = new Proxy(mock, {
    get(target, name) {
      accessed.push(String(name));
      return target[name];
    },
  });
  Object.defineProperty(modules, 'CacheVideoHttpProxy', {
    configurable: true,
    get() {
      accessed.push('(lookup)');
      return module;
    },
  });
  return accessed;
}

const importLibrary = () => require('../index') as Library;

afterEach(() => {
  delete app.__turboModuleProxy;
  mockEffects.length = 0;
});

describe('REQ-28: importing the package', () => {
  it('28.1 calls no native method and builds no manager', async () => {
    const accessed = recordingModule(freshNativeModules());
    const created = jest.spyOn(
      require('../CacheManagerParts/state'),
      'createState'
    );

    const library = importLibrary();
    await flush();

    expect(typeof library.CacheManagerProvider).toBe('function');
    expect(accessed).toEqual([]);
    // every manager makes its state, so none was built
    expect(created).not.toHaveBeenCalled();
  });

  it('28.2 twice makes no call', async () => {
    const modules = freshNativeModules();
    const accessed = recordingModule(modules);

    expect(importLibrary()).toBe(importLibrary());
    jest.resetModules();
    recordingModule(require('react-native').NativeModules);
    importLibrary();
    await flush();

    expect(accessed).toEqual([]);
  });

  it.each([
    ['the older architecture', false],
    ['the new architecture', true],
  ])('28.3 with no native module, on %s, does not throw', (_name, turbo) => {
    delete freshNativeModules().CacheVideoHttpProxy;
    if (turbo) {
      // the registry answers nothing: a lookup of the module would throw
      app.__turboModuleProxy = () => null;
    }

    expect(importLibrary).not.toThrow();
  });

  it('28.4 native calls begin only when the provider mounts', async () => {
    const accessed = recordingModule(freshNativeModules());
    require('../__mock__/native-cache-video-http-proxy').__enableRustIndex();
    const { CacheManagerProvider } = importLibrary();
    await flush();
    expect(accessed).toEqual([]);

    CacheManagerProvider({ children: null });
    const cleanups = mockEffects.splice(0).map((effect) => effect());
    await flush();

    expect(accessed).toContain('rustInit');
    expect(accessed).toContain('rustServe');
    cleanups.forEach((cleanup) => typeof cleanup === 'function' && cleanup());
  });

  it('28.5 succeeds when the native module lookup throws', () => {
    let lookups = 0;
    Object.defineProperty(freshNativeModules(), 'CacheVideoHttpProxy', {
      configurable: true,
      get() {
        lookups += 1;
        throw new Error('the native lookup failed');
      },
    });

    expect(importLibrary).not.toThrow();
    expect(lookups).toBe(0);
  });
});
