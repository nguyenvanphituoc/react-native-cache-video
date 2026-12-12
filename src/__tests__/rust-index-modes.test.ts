/**
 * Who owns a cache folder in each start: the core's index in the in-scope mode
 * (`rustPlayback` on, no `urlKeyExtractor`, a built-in policy), the JavaScript
 * registry in every other one, and never both.
 *
 * The repo has no React renderer, so the provider function is called with a
 * minimal stand-in for React's hooks, as in `rust-switch.test.ts`.
 */
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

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
const { CacheManager, CACHE_INDEX_NOTICE_EVENT, __resetServerStateForTests } =
  require('../ProxyCacheManager') as typeof import('../ProxyCacheManager');
const { FreePolicy } =
  require('../Provider/MemoryCacheFreePolicy') as typeof import('../Provider/MemoryCacheFreePolicy');
const { LFUPolicy } =
  require('../Provider/MemoryCacheLFUPolicy') as typeof import('../Provider/MemoryCacheLFUPolicy');
const { LFUSizePolicy } =
  require('../Provider/MemoryCacheLFUSizePolicy') as typeof import('../Provider/MemoryCacheLFUSizePolicy');
const CacheKeyPolicy =
  require('../Utils/cacheKeyPolicy') as typeof import('../Utils/cacheKeyPolicy');

const mock = NativeProxyMock as any;
const PORT = 50555;
const flush = () => new Promise((resolve) => setImmediate(resolve));

type Props = { rustPlayback?: boolean; cachePolicy?: any };

/** One `<CacheManagerProvider>`, mounted: its effects have run. */
function mount(props: Props) {
  const slots: Slot[] = [];
  const render = (next: Props) => {
    hooks.slots = slots;
    hooks.index = 0;
    const element = CacheManagerProvider({ children: null, ...next }) as any;
    const effects = hooks.pending.splice(0);
    return {
      manager: element.props.value.cacheManager as InstanceType<
        typeof CacheManager
      >,
      commit: () => effects.forEach((run) => run()),
    };
  };
  const first = render(props);
  first.commit();
  return {
    manager: first.manager,
    update: (next: Props) => render(next).commit(),
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}

/** A manager as the other tests build it: no provider. */
async function startManager(
  policy: any,
  options: { rustPlayback?: boolean; delegate?: any } = {}
) {
  const manager = new CacheManager('rust-index-modes', true);
  manager.rustPlayback = options.rustPlayback ?? true;
  manager.enableMemoryCache(policy);
  if (options.delegate) {
    manager.setMemoryCacheDelegate(options.delegate);
  }
  await manager.enableBridgeServer(PORT);
  return manager;
}

const registryFile = (manager: { localFileUrl: string }) =>
  manager.localFileUrl;
const wasRead = (path: string) =>
  (BlobUtilMock.fs.readFile as jest.Mock).mock.calls.some(([p]) => p === path);
const wasWritten = (path: string) =>
  (BlobUtilMock.fs.writeFile as jest.Mock).mock.calls.some(([p]) => p === path);

describe('who owns the cache folder', () => {
  let managers: Array<InstanceType<typeof CacheManager>> = [];
  const warn = jest.spyOn(console, 'warn');

  async function started(...args: Parameters<typeof startManager>) {
    const manager = await startManager(...args);
    managers.push(manager);
    return manager;
  }

  beforeEach(() => {
    resetTestHarness();
    mock.__enableRustIndex();
    __resetServerStateForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    warn.mockImplementation(() => {});
    managers = [];
  });

  afterEach(async () => {
    managers.forEach((manager) => manager.disableBridgeServer());
    await flush();
    warn.mockReset();
  });

  describe('the in-scope mode', () => {
    it.each([
      ['FreePolicy', () => new FreePolicy(), 0, 1],
      ['LFUPolicy', () => new LFUPolicy(3), 1, 3],
      ['LFUSizePolicy', () => new LFUSizePolicy(2), 2, 2 * 1024 * 1024],
    ] as Array<[string, () => any, number, number]>)(
      'with %s the core index decides and JavaScript does not load, evict or write',
      async (_name, policy, kind, capacity) => {
        BlobUtilMock.__seedFile(
          `${new CacheManager('probe', true).localFileUrl}`,
          '{"version":2,"lruCachedLocalFiles":[]}'
        );
        const manager = await started(policy());

        expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
        const [folder, policyCode, limit, owned] =
          mock.rustIndexStart.mock.calls[0];
        expect(folder).toBe(manager.cacheFolder);
        expect(policyCode).toBe(kind);
        expect(limit).toBe(capacity);
        expect(owned).toBe(true);
        expect(mock.rustServe).toHaveBeenCalledTimes(1);
        expect(manager.memoryCache).toBeUndefined();
        expect(wasRead(registryFile(manager))).toBe(false);

        manager.disableBridgeServer();
        manager.disableMemoryCache();
        await flush();

        expect(wasWritten(registryFile(manager))).toBe(false);
        expect(mock.rustIndexStop).toHaveBeenCalled();
        expect(mock.__contractViolations).toEqual([]);
      }
    );

    it('says which owner it chose, once for the start', async () => {
      const notices = recordEvents(CACHE_INDEX_NOTICE_EVENT);

      await started(new LFUPolicy(3));

      expect(notices.events).toEqual([
        expect.objectContaining({ code: 'index-mode', detail: 'core-index' }),
      ]);
    });

    it('starts the index on each start, never on a poll', async () => {
      const manager = await started(new LFUPolicy(3));
      await (manager as any).syncRustCore();
      await (manager as any).syncRustCore();
      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);

      manager.disableBridgeServer('backgrounded');
      await manager.enableBridgeServer(PORT);

      expect(mock.rustIndexStart).toHaveBeenCalledTimes(2);
      expect(mock.rustIndexStop).toHaveBeenCalledTimes(1);
    });

    it('does not load the registry either when the provider starts it', async () => {
      const { manager, unmount } = mount({
        rustPlayback: true,
        cachePolicy: new LFUPolicy(4),
      });
      await flush();

      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      expect(manager.memoryCache).toBeUndefined();
      expect(wasRead(registryFile(manager))).toBe(false);

      unmount();
      await flush();
      expect(wasWritten(registryFile(manager))).toBe(false);
    });
  });

  describe('the JavaScript registry keeps the folder', () => {
    const never = (manager: InstanceType<typeof CacheManager>) => {
      expect(mock.rustIndexStart).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.anything(),
        true
      );
      expect(mock.rustIndexRegister).not.toHaveBeenCalled();
      expect(mock.__rustIndex()).toBeNull();
      expect(manager.memoryCache).toBeDefined();
    };

    it('in the default proxy', async () => {
      const manager = await started(new LFUPolicy(3), { rustPlayback: false });

      never(manager);
      expect(mock.rustServe).not.toHaveBeenCalled();
    });

    it('with a urlKeyExtractor, even with rustPlayback on', async () => {
      CacheKeyPolicy.setDefaultCacheKeyPolicy({
        urlKeyExtractor: (url: string) => url,
      } as any);

      const manager = await started(new LFUPolicy(3));

      never(manager);
      expect(mock.rustServe).not.toHaveBeenCalled();
    });

    it('with a custom policy, even a subclass of a built-in one', async () => {
      class Mine extends LFUPolicy {}
      const plain = {
        onAccess() {},
        onEvict() {},
        clear() {},
        removeEntry() {},
        get dataSource() {
          return {};
        },
        set dataSource(_value: any) {},
      };

      for (const policy of [new Mine(3), plain]) {
        resetTestHarness();
        mock.__enableRustIndex();
        const manager = await started(policy);
        never(manager);
        expect(mock.rustServe).toHaveBeenCalledTimes(1);
      }
    });

    it('with a custom MemoryCacheDelegate, even with a built-in policy', async () => {
      const delegate = { didEvictHandler: jest.fn() };

      const manager = await started(new LFUPolicy(3), { delegate });

      never(manager);
      expect(manager.memoryCache?.delegate).toBe(delegate);
    });

    it('says so for the start', async () => {
      const notices = recordEvents(CACHE_INDEX_NOTICE_EVENT);

      await started(new LFUPolicy(3), { rustPlayback: false });

      expect(notices.events).toEqual([
        expect.objectContaining({ code: 'index-mode', detail: 'js-registry' }),
      ]);
    });

    it('with a policy that fails the guard: no registry and no index', async () => {
      const { manager } = mount({ rustPlayback: true, cachePolicy: {} });
      await flush();

      expect(manager.memoryCache).toBeUndefined();
      expect(mock.rustIndexStart).not.toHaveBeenCalled();
      expect(mock.rustServe).toHaveBeenCalledTimes(1);
    });
  });

  describe('turning the option off and on', () => {
    it('never touches the old file, and JavaScript reconciles with the disk', async () => {
      const manager = new CacheManager('rust-index-modes', true);
      managers.push(manager);
      const old = registryFile(manager);
      const evictedByCore = `${manager.cacheFolder}react-native-cache-video-gone.mp4`;
      const kept = `${manager.cacheFolder}react-native-cache-video-kept.mp4`;
      BlobUtilMock.__seedFile(
        old,
        JSON.stringify({
          lruCachedLocalFiles: [
            ['gone', { kind: 'media', path: evictedByCore, bytes: 5 }],
            ['kept', { kind: 'media', path: kept, bytes: 5 }],
          ],
          referenceBit: { gone: 1, kept: 1 },
          version: 2,
          segmentTotalLengths: {},
        })
      );
      BlobUtilMock.__seedFile(kept, 'video');
      const before = BlobUtilMock.__getFile(old);

      // the option on: the core's index runs, the old file stays as it is
      manager.rustPlayback = true;
      manager.enableMemoryCache(new LFUPolicy(3));
      await manager.enableBridgeServer(PORT);
      manager.disableBridgeServer();
      manager.disableMemoryCache();
      await flush();
      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      expect(BlobUtilMock.__getFile(old)).toBe(before);
      expect(wasRead(old)).toBe(false);
      expect(wasWritten(old)).toBe(false);

      // the option off: JavaScript loads it; the file the core evicted is gone
      manager.rustPlayback = false;
      manager.enableMemoryCache(new LFUPolicy(3));
      await manager.enableBridgeServer(PORT);
      await flush();
      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      expect(wasRead(old)).toBe(true);
      await expect(manager.getCachedFileAsync('x')).resolves.toBeUndefined();
      expect(BlobUtilMock.fs.unlink).not.toHaveBeenCalled();
      expect(BlobUtilMock.__hasFile(kept)).toBe(true);
      manager.disableBridgeServer();
      manager.disableMemoryCache();
      await flush();

      // the option on again: the index starts again, over what JavaScript saved
      const savedByJavaScript = BlobUtilMock.__getFile(old);
      (BlobUtilMock.fs.readFile as jest.Mock).mockClear();
      manager.rustPlayback = true;
      manager.enableMemoryCache(new LFUPolicy(3));
      await manager.enableBridgeServer(PORT);
      await flush();
      expect(mock.rustIndexStart).toHaveBeenCalledTimes(2);
      expect(manager.memoryCache).toBeUndefined();
      expect(BlobUtilMock.__getFile(old)).toBe(savedByJavaScript);
      expect(wasRead(old)).toBe(false);
    });

    it('switches the owner at the start the provider makes', async () => {
      const policy = new LFUPolicy(3);
      const { manager, update, unmount } = mount({
        rustPlayback: true,
        cachePolicy: policy,
      });
      await flush();
      expect(manager.memoryCache).toBeUndefined();
      expect(mock.__rustIndex()).not.toBeNull();

      update({ rustPlayback: false, cachePolicy: policy });
      await flush();

      // the index closed, the JavaScript registry is back, no second index
      expect(mock.__rustIndex()).toBeNull();
      expect(manager.memoryCache).toBeDefined();
      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      unmount();
    });
  });

  describe('the index cannot start', () => {
    it.each([
      ['the folder cannot be written', () => mock.__setRustIndexUnwritable()],
      ['the core has no index', () => resetTestHarness()],
    ])(
      'falls back to the JavaScript registry when %s',
      async (_why, arrange) => {
        arrange();
        const notices = recordEvents(CACHE_INDEX_NOTICE_EVENT);

        const manager = await started(new LFUPolicy(1));

        expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
        expect(mock.__rustIndex()).toBeNull();
        // the core still serves; JavaScript lists and evicts, and only it
        expect(mock.rustServe).toHaveBeenCalledTimes(1);
        expect(manager.memoryCache).toBeDefined();
        expect(notices.events).toEqual([
          expect.objectContaining({
            code: 'index-mode',
            detail: 'js-registry',
          }),
        ]);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('JavaScript registry')
        );
        const memory = manager.memoryCache!;
        memory.put('a', { kind: 'media', path: 'a', bytes: 1 } as any);
        memory.put('b', { kind: 'media', path: 'b', bytes: 1 } as any);
        expect(mock.rustIndexRegister).not.toHaveBeenCalled();
        expect(mock.rustIndexRemove).not.toHaveBeenCalled();
      }
    );

    it('falls back for a limit the core refuses', async () => {
      const manager = await started(new LFUPolicy(0));

      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      expect(mock.__rustIndex()).toBeNull();
      expect(manager.memoryCache).toBeDefined();
    });
  });
});
