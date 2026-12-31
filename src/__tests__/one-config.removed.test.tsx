/** one-config — REQ-26: a removed option or provider property is refused. */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { resetTestHarness } from '../__mock__/harness';

// The repo has no React renderer: the provider function is called with a
// stand-in for React's hooks (as provider-config.test.ts does).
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

const { CacheManagerProvider, LFUPolicy, MIGRATION_GUIDE } =
  require('../index') as typeof import('../index');
const { __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');

const mock = NativeProxyMock as any;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const views: Array<{ unmount: () => void }> = [];

function mount(initial: Record<string, unknown>) {
  const slots: Slot[] = [];
  let element: any;
  const render = (props: Record<string, unknown>) => {
    hooks.slots = slots;
    hooks.index = 0;
    element = CacheManagerProvider({ children: null, ...props } as any);
    hooks.pending.splice(0).forEach((run) => run());
  };
  render(initial);
  const view = {
    update: render,
    manager: () => element.props.value.cacheManager,
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
  views.push(view);
  return view;
}

// Nothing of either engine was asked to run.
function expectNoServer() {
  expect(mock.rustInit).not.toHaveBeenCalled();
  expect(mock.rustServe).not.toHaveBeenCalled();
  expect(mock.rustIndexStart).not.toHaveBeenCalled();
  expect(mock.start).not.toHaveBeenCalled();
}

const originalServe = mock.rustServe.getMockImplementation()!;
let warn: jest.SpyInstance;

beforeEach(() => {
  resetTestHarness();
  __resetServerStateForTests();
  mock.rustServe.mockImplementation(originalServe);
  mock.__enableRustIndex();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  views.splice(0).forEach((view) => view.unmount());
  warn.mockRestore();
});

// Each removed name, how an app gives it, and a value it used to take.
const PROPS: Array<[string, unknown]> = [
  ['cachePolicy', new LFUPolicy(5)],
  ['rustPlayback', true],
  ['devMode', true],
];
const OPTIONS: Array<[string, unknown]> = [
  ['legacyJsProxy', true],
  ['delegate', { didEvictHandler: async () => {} }],
  ['urlKeyExtractor', (url: string) => url],
  ['onAccess', () => {}],
  ['onEvict', () => {}],
];
const given: Array<[string, (value: unknown) => object, unknown]> = [
  ...PROPS.map(
    ([name, value]) =>
      [name, (v: unknown) => ({ [name]: v }), value] as [
        string,
        (v: unknown) => object,
        unknown
      ]
  ),
  ...OPTIONS.map(
    ([name, value]) =>
      [name, (v: unknown) => ({ config: { [name]: v } }), value] as [
        string,
        (v: unknown) => object,
        unknown
      ]
  ),
];

async function refusalsOf(props: object) {
  const onConfigError = jest.fn();
  const view = mount({ ...props, onConfigError });
  await flush();
  return { view, errors: onConfigError.mock.calls.map((call) => call[0]) };
}

describe('REQ-26: removed options and properties', () => {
  it.each(given)(
    '26.1 %s is refused with OPTION_REMOVED naming it, and no server starts',
    async (name, propsWith, value) => {
      const { view, errors } = await refusalsOf(propsWith(value));

      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe('OPTION_REMOVED');
      expect(errors[0].field).toBe(name);
      expect(errors[0].message).toContain(name);
      expect(errors[0].message).toContain(MIGRATION_GUIDE);
      expectNoServer();
      expect(view.manager().serverState.status).toBe('idle');
    }
  );

  it.each(given)(
    '26.2 %s set to false or null is still refused',
    async (name, propsWith) => {
      for (const value of [false, null]) {
        const { errors } = await refusalsOf(propsWith(value));

        expect(errors.map((error) => [error.code, error.field])).toEqual([
          ['OPTION_REMOVED', name],
        ]);
      }
      expectNoServer();
    }
  );

  it('26.2 every removed name set to undefined is accepted', async () => {
    const all = (names: Array<[string, unknown]>) =>
      Object.fromEntries(names.map(([name]) => [name, undefined]));

    const { errors } = await refusalsOf({
      ...all(PROPS),
      config: all(OPTIONS),
    });

    expect(errors).toEqual([]);
    expect(mock.rustServe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a number', () => 5],
    ['an array', () => []],
    ['a string', () => 'cache'],
    ['null', () => null],
    ['a number for its cache', () => ({ cache: 5 })],
  ])(
    '26.3 a config that is %s is CONFIG_INVALID, said once',
    async (_name, config) => {
      const onConfigError = jest.fn();
      const view = mount({ config: config(), onConfigError });
      await flush();
      // written inline: a new value at every render
      view.update({ config: config(), onConfigError });
      await flush();

      expect(onConfigError).toHaveBeenCalledTimes(1);
      expect(onConfigError.mock.calls[0]![0].code).toBe('CONFIG_INVALID');
      expectNoServer();
    }
  );

  it.each([
    ['option', { config: { legacyJsProxy: true } }],
    ['property', { devMode: true }],
    ['value', { config: { cache: { maxVideos: 0 } } }],
  ])(
    '26.4 a refused %s corrected on a re-render starts the server',
    async (_name, refused) => {
      const { view, errors } = await refusalsOf(refused);
      expect(errors).toHaveLength(1);
      expect(mock.rustServe).not.toHaveBeenCalled();

      view.update({ config: { cache: { maxVideos: 3 } } });
      await flush();

      expect(mock.rustServe).toHaveBeenCalledTimes(1);
      expect(view.manager().serverState.status).toBe('ready');

      // a later change is applied to the running server, not a second start
      view.update({ config: { cache: { maxVideos: 4 } } });
      await flush();
      expect(mock.rustServe).toHaveBeenCalledTimes(1);
      expect(view.manager().serverState.status).toBe('ready');
    }
  );

  it.each(given)(
    '26.5 with no onConfigError, %s is a warning and nothing is thrown',
    async (name, propsWith, value) => {
      expect(() => mount(propsWith(value) as any)).not.toThrow();
      await flush();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain('OPTION_REMOVED');
      expect(String(warn.mock.calls[0]![0])).toContain(name);
      expectNoServer();
    }
  );
});
