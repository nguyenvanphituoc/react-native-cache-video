/** Removal and cached files when no server answers yet, and the formats. */
import {
  HLS,
  MP4,
  PORT,
  adds,
  calls,
  mock,
  newManager,
  setUp,
  started,
  tearDown,
  tick,
} from '../__mock__/release-fixes-helpers';

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => 'done',
    (error: any) => error.code as string
  );

beforeEach(setUp);
afterEach(tearDown);

describe('removal before the server is ready', () => {
  it.each([
    ['clearCache', 'rustIndexClear', (m: any) => m.clearCache()],
    [
      'removeCachedVideo',
      'rustRemoveUrl',
      (m: any) => m.removeCachedVideo(MP4),
    ],
  ])('%s from a mount effect succeeds', async (_name, native, call) => {
    const manager = newManager();
    // the order of a mount: the child asks first, the provider starts after
    const asked = outcome(call(manager));
    await manager.configure({});
    await manager.enableBridgeServer(PORT);
    await tick();

    expect(await asked).toBe('done');
    expect(calls(native)).toHaveLength(1);
    manager.disableBridgeServer();
  });

  it('asked in the background, it runs when the app is back', async () => {
    const manager = await started();
    manager.disableBridgeServer();
    manager.disableBridgeServer('backgrounded');

    const asked = outcome(manager.removeCachedVideo(MP4));
    await tick(100);
    manager.disableBridgeServer();
    await manager.enableBridgeServer(PORT);
    await tick();

    expect(await asked).toBe('done');
    manager.disableBridgeServer();
  });

  it('rejects when no server ever starts', async () => {
    const asked = outcome(newManager().clearCache());
    await tick(60_000);

    expect(await asked).toBe('CACHE_INDEX_UNAVAILABLE');
  });
});

describe('cached files while no server answers', () => {
  it('getCachedFileAsync asked before ready waits for the server', async () => {
    mock.__setRustCached(MP4, 10);
    const manager = newManager();
    const asked = manager.getCachedFileAsync(MP4);
    await manager.configure({});
    await manager.enableBridgeServer(PORT);
    await tick();

    expect(await asked).toMatch(/react-native-cache-video-.*mp4$/);
    manager.disableBridgeServer();
  });

  it('a file seen before still plays in the background', async () => {
    mock.__setRustCached(MP4, 10);
    const manager = await started();
    const file = await manager.getCachedFileAsync(MP4);
    manager.disableBridgeServer('backgrounded');

    expect(await manager.getCachedFileAsync(MP4)).toBe(file);
    expect(await manager.playableUrlFor(MP4)).toBe(file);
  });

  it('a file not asked for yet is found in the background', async () => {
    mock.__setRustCached(MP4, 10);
    const manager = await started();
    manager.disableBridgeServer('backgrounded');

    expect(await manager.getCachedFileAsync(MP4)).toContain('.mp4');
  });

  it.each([
    ['removeCachedVideo', (m: any) => m.removeCachedVideo(MP4)],
    ['clearCache', (m: any) => m.clearCache()],
    ['clear', (m: any) => m.clear()],
    [
      'an eviction',
      async (m: any) => {
        const file = (await m.getCachedFileAsync(MP4)).split('/').pop();
        mock.__setRustReports([
          { kind: 'evicted', owner: file, files: [file], bytes: 10 },
        ]);
        await tick(600);
        // the core deleted the file it reports
        mock.__forgetRustCached(MP4);
      },
    ],
  ])('a file gone by %s is not answered', async (_name, remove) => {
    mock.__setRustCached(MP4, 10);
    const manager = await started();
    await manager.getCachedFileAsync(MP4);

    await remove(manager);
    manager.disableBridgeServer('backgrounded');

    expect(await manager.getCachedFileAsync(MP4)).toBeUndefined();
  });
});

describe('.webm, .avi and .wmv are cached, as 0.8.1 did', () => {
  it.each(['webm', 'avi', 'WMV'])('.%s', async (extension) => {
    const url = `https://cdn.example.com/v/movie.${extension}?sig=1`;
    const manager = await started();

    expect(manager.reverseProxyURL(url)).toContain('http://127.0.0.1:');
    expect(await manager.playableUrlFor(url)).toBe(url);
    await tick();
    expect(adds()).toEqual([[url]]);
    expect(manager.reverseProxyURL(HLS)).toContain('127.0.0.1');
    manager.disableBridgeServer();
  });
});
