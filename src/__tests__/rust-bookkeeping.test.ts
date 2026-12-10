/**
 * The cache index while the Rust core writes: what the core reports is listed,
 * and remove, eviction and clear stop the core before they delete.
 *
 * The core's side of the same rules is `rust/tests/cancel.rs`.
 */
import { CacheManager, __resetServerStateForTests } from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { LFUSizePolicy } from '../Provider/MemoryCacheLFUSizePolicy';
import {
  __resetPinGenerationGuardForTests,
  isEvictable,
} from '../Libs/pinGenerationGuard';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import { resetTestHarness } from '../__mock__/harness';

const PORT = 50321;
const VIDEO = 'https://cdn.example.com/v/index.m3u8';
const OTHER = 'https://cdn.example.com/w/index.m3u8';

const rustCancel = NativeProxyMock.rustCancel as jest.Mock;
const rustPoll = NativeProxyMock.rustPoll as jest.Mock;
const unlink = BlobUtilMock.fs.unlink as jest.Mock;

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('the cache index while the Rust core writes', () => {
  let manager: CacheManager;

  const key = (url: string) => CacheKeyPolicy.keyFor(url);
  const name = (url: string) => `${KEY_PREFIX}-${key(url)}.m3u8`;
  const path = (file: string) => manager.cacheFolder + file;
  const entry = (url: string) => manager.memoryCache?.get(key(url)) as any;
  const sync = () => (manager as any).syncRustCore() as Promise<void>;
  const SEG = `${KEY_PREFIX}-AA11.ts`;
  const PART = `${KEY_PREFIX}-BB22-0-99.m4s`;

  const playlist = (url: string, bytes = 120) => ({
    kind: 'playlist',
    file: name(url),
    status: 'MISS',
    bytes,
  });
  const file = (url: string, fileName: string, more: object = {}) => ({
    kind: 'file',
    owner: name(url),
    file: fileName,
    bytes: 100,
    ...more,
  });

  const seed = (...files: string[]) =>
    files.forEach((one) => BlobUtilMock.__seedFile(path(one), 'x'));
  const exists = (one: string) => BlobUtilMock.fs.exists(path(one));

  async function start(policy = new FreePolicy() as any) {
    manager = new CacheManager('rust-bookkeeping', true);
    manager.rustPlayback = true;
    manager.enableMemoryCache(policy);
    await manager.enableBridgeServer(PORT);
  }

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    __resetPinGenerationGuardForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
  });

  afterEach(async () => {
    manager.disableBridgeServer();
    await flush();
  });

  it('lists the reported playlist and segments, with their totals', async () => {
    await start();
    NativeProxyMock.__setRustReports([
      playlist(VIDEO),
      file(VIDEO, SEG),
      file(VIDEO, PART, { total: 5000 }),
      file(VIDEO, SEG),
    ]);

    await sync();

    expect(entry(VIDEO)).toMatchObject({
      kind: 'hls',
      playlistPath: path(name(VIDEO)),
      segmentPaths: [path(SEG), path(PART)],
      bytes: 320,
    });
    expect((manager as any)._segmentTotalLengths.get(path(PART))).toBe(5000);
    expect(NativeProxyMock.__contractViolations).toEqual([]);
  });

  it('asks the core by itself while it serves, and not after', async () => {
    jest.useFakeTimers();
    try {
      await start();
      NativeProxyMock.__setRustReports([playlist(VIDEO)]);
      await jest.advanceTimersByTimeAsync(1100);
      expect(rustPoll.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(entry(VIDEO)).toBeDefined();

      manager.disableBridgeServer('backgrounded');
      await jest.advanceTimersByTimeAsync(0);
      rustPoll.mockClear();
      await jest.advanceTimersByTimeAsync(2000);
      expect(rustPoll).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('lists and saves what the core wrote last when it is stopped', async () => {
    await start();
    NativeProxyMock.__setRustReports([
      playlist(VIDEO),
      file(VIDEO, PART, { total: 5000 }),
    ]);

    manager.disableBridgeServer('backgrounded');
    await flush();

    const saved = JSON.parse(
      await BlobUtilMock.fs.readFile((manager as any).localFileUrl)
    );
    expect(saved.segmentTotalLengths).toEqual({ [path(PART)]: 5000 });
    expect(saved.lruCachedLocalFiles[0][0]).toBe(key(VIDEO));
  });

  it('hands the saved totals to the core before it starts', async () => {
    await start();
    NativeProxyMock.__setRustReports([
      playlist(VIDEO),
      file(VIDEO, PART, { total: 5000 }),
    ]);
    manager.disableBridgeServer();
    await flush();
    NativeProxyMock.rustSaveTotals.mockClear();
    NativeProxyMock.rustServe.mockClear();

    // a new launch: only the saved registry knows the total
    await start();

    const save = NativeProxyMock.rustSaveTotals as jest.Mock;
    expect(save).toHaveBeenCalledWith(manager.cacheFolder, `5000\t${PART}\n`);
    expect(save.mock.invocationCallOrder[0]!).toBeLessThan(
      (NativeProxyMock.rustServe as jest.Mock).mock.invocationCallOrder[0]!
    );
    expect(NativeProxyMock.__contractViolations).toEqual([]);
  });

  it('does not list again a video evicted a moment before', async () => {
    await start();
    NativeProxyMock.__setRustReports([playlist(VIDEO)]);
    await sync();
    seed(name(VIDEO));
    NativeProxyMock.__setRustReports([playlist(VIDEO), file(VIDEO, SEG)]);

    // the poll is on its way when the eviction happens
    const inFlight = sync();
    const evicted = entry(VIDEO);
    manager.memoryCache!.syncCache(key(VIDEO));
    await manager.didEvictHandler(key(VIDEO), evicted);
    await inFlight;

    expect(rustCancel).toHaveBeenCalledWith(name(VIDEO), false);
    expect(entry(VIDEO)).toBeUndefined();

    // a request for the playlist after that is a new life of the video
    NativeProxyMock.__setRustReports([playlist(VIDEO)]);
    await sync();
    expect(entry(VIDEO)).toBeDefined();
  });

  it('ignores reports with missing or wrong fields', async () => {
    await start();
    const good = playlist(VIDEO);
    NativeProxyMock.__setRustReports([
      null,
      7,
      {},
      { kind: 'playlist', status: 'MISS' },
      { ...good, status: 'HIT' },
      { ...good, bytes: '9' },
      { ...good, bytes: -1 },
      { ...good, file: '../outside.m3u8' },
      { ...good, file: `${KEY_PREFIX}-a/../../b` },
      { kind: 'file', file: SEG, bytes: 1 },
      file(VIDEO, SEG, { bytes: undefined }),
      file(VIDEO, SEG, { total: 'many' }),
      { kind: 'other', file: SEG },
    ]);

    await expect(sync()).resolves.toBeUndefined();
    expect(entry(VIDEO)).toBeUndefined();

    for (const answer of ['not json', '[]', '{"port":"x"}', undefined]) {
      rustPoll.mockReturnValueOnce(Promise.resolve(answer));
      await expect(sync()).resolves.toBeUndefined();
    }
    rustPoll.mockReturnValueOnce(Promise.reject(new Error('no core')));
    await expect(sync()).resolves.toBeUndefined();
    expect(manager.serverState.status).toBe('ready');
  });

  it('remove: waits for the cancel, then deletes named and listed files', async () => {
    await start();
    NativeProxyMock.__setRustReports([playlist(VIDEO), file(VIDEO, SEG)]);
    await sync();
    seed(name(VIDEO), SEG, PART);
    // the core names a part it wrote but has not reported yet
    let release = (_files: string) => {};
    rustCancel.mockImplementationOnce(
      () => new Promise<string>((resolve) => (release = resolve))
    );
    unlink.mockClear();

    const removing = manager.removeCachedVideo(VIDEO);
    await flush();
    expect(rustCancel).toHaveBeenCalledWith(name(VIDEO), true);
    expect(unlink).not.toHaveBeenCalled();
    release(JSON.stringify([name(VIDEO), SEG, PART, '../outside']));
    await removing;

    for (const one of [name(VIDEO), SEG, PART]) {
      expect(await exists(one)).toBe(false);
    }
    expect(unlink).not.toHaveBeenCalledWith(path('../outside'));
    expect(entry(VIDEO)).toBeUndefined();
  });

  it('remove of a master takes the entry of its variant', async () => {
    await start();
    NativeProxyMock.__setRustReports([
      playlist(VIDEO),
      playlist(OTHER),
      file(OTHER, SEG),
    ]);
    await sync();
    seed(name(VIDEO), name(OTHER), SEG);
    NativeProxyMock.__setRustFiles([name(VIDEO), name(OTHER)]);

    await manager.removeCachedVideo(VIDEO);

    expect(entry(OTHER)).toBeUndefined();
    expect(await exists(SEG)).toBe(false);
    expect(await exists(name(OTHER))).toBe(false);
  });

  it('remove: a rejected cancel still deletes the listed files', async () => {
    await start();
    NativeProxyMock.__setRustReports([playlist(VIDEO), file(VIDEO, SEG)]);
    await sync();
    seed(name(VIDEO), SEG);
    NativeProxyMock.__setRustCancelRejection('core gone');

    await expect(manager.removeCachedVideo(VIDEO)).resolves.toBeUndefined();

    expect(rustCancel).toHaveBeenCalled();
    expect(await exists(name(VIDEO))).toBe(false);
    expect(await exists(SEG)).toBe(false);
    expect(entry(VIDEO)).toBeUndefined();
  });

  it('clear: stops every write before the folder is emptied', async () => {
    await start();
    seed(SEG);
    NativeProxyMock.__setRustReports([playlist(VIDEO)]);
    const inFlight = sync();
    unlink.mockClear();

    await manager.clearCache();
    await inFlight;

    expect(rustCancel).toHaveBeenCalledWith('', true);
    expect(rustCancel.mock.invocationCallOrder[0]!).toBeLessThan(
      unlink.mock.invocationCallOrder[0]!
    );
    expect(entry(VIDEO)).toBeUndefined();
  });

  it('does not evict a video the core is fetching for', async () => {
    await start(new LFUSizePolicy(1));
    const big = 700 * 1024;
    const third = 'https://cdn.example.com/x/index.m3u8';
    NativeProxyMock.__setRustReports(
      [playlist(VIDEO, big), playlist(OTHER, 10)],
      [name(VIDEO)]
    );
    await sync();
    expect(isEvictable(key(VIDEO))).toBe(false);

    NativeProxyMock.__setRustReports(
      [playlist(third, big), playlist(OTHER, 10)],
      [name(VIDEO)]
    );
    await sync();
    await flush();
    // room was made, with the other large video
    expect(rustCancel).toHaveBeenCalledWith(name(third), false);
    expect(rustCancel).not.toHaveBeenCalledWith(name(VIDEO), false);
    expect(entry(VIDEO)).toBeDefined();

    NativeProxyMock.__setRustReports([]);
    await sync();
    expect(isEvictable(key(VIDEO))).toBe(true);
  });

  it('leaves the core alone with the option off', async () => {
    manager = new CacheManager('rust-bookkeeping', true);
    manager.enableMemoryCache(new FreePolicy());
    await manager.enableBridgeServer(PORT);

    await manager.removeCachedVideo(VIDEO);
    await manager.clearCache();
    manager.disableBridgeServer();

    expect(rustCancel).not.toHaveBeenCalled();
    expect(rustPoll).not.toHaveBeenCalled();
  });
});
