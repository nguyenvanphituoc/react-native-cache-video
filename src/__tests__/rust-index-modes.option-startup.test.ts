/** rust-index-modes — turning the option off and on, and an index that cannot start. */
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
const { LFUPolicy } =
  require('../Provider/MemoryCacheLFUPolicy') as typeof import('../Provider/MemoryCacheLFUPolicy');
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
