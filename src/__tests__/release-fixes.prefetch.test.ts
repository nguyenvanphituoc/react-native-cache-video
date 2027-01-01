/** Pre-cached videos survive a server restart; removals still cancel them. */
import {
  MP4,
  PORT,
  adds,
  calls,
  mock,
  setUp,
  started,
  tearDown,
  tick,
} from '../__mock__/release-fixes-helpers';

const OTHER = 'https://cdn.example.com/v/other.mp4';
const busy = () =>
  mock.rustPrefetchStatus.mockImplementation(async () =>
    JSON.stringify({
      code: 0,
      queued: 1,
      active: 1,
      done: 0,
      failed: 0,
      paused: false,
    })
  );
const idle = mock.rustPrefetchStatus.getMockImplementation();

async function restart(manager: any) {
  manager.disableBridgeServer('backgrounded');
  mock.rustPrefetchAdd.mockClear();
  await manager.enableBridgeServer(PORT);
  await tick();
}

beforeEach(() => {
  setUp();
  mock.rustPrefetchStatus.mockImplementation(idle);
});
afterEach(tearDown);

describe('pre-cache across a server restart', () => {
  it('sends the unfinished videos again', async () => {
    busy();
    const manager = await started();
    await manager.preCacheFor(MP4);
    await manager.preCacheForList([OTHER]);
    await tick(600);

    await restart(manager);

    // call by call: the core serves the newest list first
    expect(adds()).toEqual([[MP4], [OTHER]]);
    manager.disableBridgeServer();
  });

  it('sends those given to prefetch() too, as many as the core took', async () => {
    busy();
    const manager = await started();
    mock.rustPrefetch.mockImplementationOnce(async () =>
      JSON.stringify({ code: 0, accepted: 1 })
    );
    await manager.prefetch([MP4, OTHER]);
    await tick(600);

    await restart(manager);

    expect(adds()).toEqual([[MP4]]);
    manager.disableBridgeServer();
  });

  it('forgets them once the core has nothing left to do', async () => {
    const manager = await started();
    await manager.preCacheFor(MP4);
    await tick(600);

    await restart(manager);

    expect(adds()).toEqual([]);
    manager.disableBridgeServer();
  });

  it.each([
    ['clear', (m: any) => m.clear()],
    ['clearCache', (m: any) => m.clearCache()],
    ['removeCachedVideo', (m: any) => m.removeCachedVideo(MP4)],
    [
      'remove by key',
      async (m: any) => m.remove((await m.explainKey(MP4)).key),
    ],
  ])('%s cancels them', async (_name, cancel) => {
    busy();
    const manager = await started();
    await manager.preCacheFor(MP4);

    await cancel(manager);
    await restart(manager);

    expect(adds()).toEqual([]);
    manager.disableBridgeServer();
  });

  it('clear() stops the running prefetch, as clearCache() does', async () => {
    const manager = await started();
    manager.setActiveWindow([MP4, OTHER], 0);
    await tick();
    mock.rustPrefetchWindow.mockClear();

    await manager.clear();

    expect(calls('rustPrefetchWindow')).toEqual([['[]']]);
    manager.disableBridgeServer();
  });
});
