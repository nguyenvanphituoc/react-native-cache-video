/**
 * The in-scope mode (`rustPlayback` on, no `urlKeyExtractor`, a built-in
 * policy): the core's index owns the folder. The public calls go to the index,
 * what JavaScript downloads is registered with it after the verified write, and
 * the status events still come from the poll.
 *
 * The core's side of the same rules is `rust/tests/index_policy.rs`; the mode
 * choice itself is in `rust-index-modes.test.ts`.
 */
import {
  CacheManager,
  CACHE_INDEX_UNAVAILABLE,
  CACHE_STATUS_EVENT,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import { FreePolicy } from '../Provider/MemoryCacheFreePolicy';
import { LFUPolicy } from '../Provider/MemoryCacheLFUPolicy';
import { __resetPinGenerationGuardForTests } from '../Libs/pinGenerationGuard';
import { KEY_PREFIX } from '../Utils/constants';
import * as CacheKeyPolicy from '../Utils/cacheKeyPolicy';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import BlobUtilMock from '../__mock__/react-native-blob-util';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

const PORT = 50444;
const MP4 = 'https://cdn.example.com/v/a.mp4';
const OTHER_MP4 = 'https://cdn.example.com/v/b.mp4';
const PLAYLIST = 'https://cdn.example.com/v/index.m3u8';

const mock = NativeProxyMock as any;
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('the core index owns the folder', () => {
  let manager: CacheManager;

  const fileOf = (url: string) =>
    CacheKeyPolicy.filePathFor(url, manager.cacheFolder, KEY_PREFIX);
  const nameOf = (url: string) => fileOf(url).slice(manager.cacheFolder.length);
  const owners = () => Object.keys(mock.__rustIndex()?.owners ?? {});
  const sync = () => (manager as any).syncRustCore() as Promise<void>;
  const warn = jest.spyOn(console, 'warn');

  async function start(policy: any = new LFUPolicy(5), rustPlayback = true) {
    manager = new CacheManager('rust-index', true);
    manager.rustPlayback = rustPlayback;
    manager.enableMemoryCache(policy);
    await manager.enableBridgeServer(PORT);
  }

  /** The origin answers with `body`, of the length it says. */
  function origin(body: string, length = body.length) {
    BlobUtilMock.__setFetchResponse({
      data: body,
      headers: { 'Content-Length': String(length) },
    });
  }

  async function cache(url: string, body = 'video-bytes') {
    origin(body);
    await manager.preCacheFor(url);
  }

  /** `resolved`, or `rejected` with the error's code. */
  async function outcome(call: () => Promise<unknown>) {
    try {
      await call();
      return 'resolved';
    } catch (error) {
      return `rejected ${(error as { code?: string }).code ?? ''}`.trim();
    }
  }

  beforeEach(() => {
    resetTestHarness();
    mock.__enableRustIndex();
    __resetServerStateForTests();
    __resetPinGenerationGuardForTests();
    CacheKeyPolicy.setDefaultCacheKeyPolicy({});
    warn.mockImplementation(() => {});
  });

  afterEach(async () => {
    manager.disableBridgeServer();
    await flush();
    warn.mockReset();
  });

  describe('public calls (REQ-6)', () => {
    it('removes one video, then clears the cache, through the index', async () => {
      await start();
      await cache(MP4);
      await cache(OTHER_MP4);
      expect(owners().sort()).toEqual([nameOf(MP4), nameOf(OTHER_MP4)].sort());
      // the old registry file is not the index: it must stay
      BlobUtilMock.__seedFile(manager.localFileUrl, '{"version":2}');
      // moving a download into place unlinks its target: count from here
      (BlobUtilMock.fs.unlink as jest.Mock).mockClear();

      await manager.removeCachedVideo(MP4);

      expect(mock.rustIndexRemove).toHaveBeenCalledWith(nameOf(MP4));
      expect(owners()).toEqual([nameOf(OTHER_MP4)]);
      expect(BlobUtilMock.__hasFile(fileOf(MP4))).toBe(false);
      expect(BlobUtilMock.__hasFile(fileOf(OTHER_MP4))).toBe(true);

      await manager.clearCache();

      expect(mock.rustIndexClear).toHaveBeenCalledTimes(1);
      expect(owners()).toEqual([]);
      expect(BlobUtilMock.__hasFile(fileOf(OTHER_MP4))).toBe(false);
      // JavaScript deleted nothing itself, and wiped no folder
      expect(BlobUtilMock.fs.unlink).not.toHaveBeenCalled();
      expect(BlobUtilMock.__getFile(manager.localFileUrl)).toBe(
        '{"version":2}'
      );
      expect(mock.__contractViolations).toEqual([]);
    });

    it('answers a video that is not cached, an empty cache and an empty list as before', async () => {
      await start();

      await expect(
        manager.removeCachedVideo('https://cdn.example.com/none.mp4')
      ).resolves.toBeUndefined();
      await expect(manager.clearCache()).resolves.toBeUndefined();
      await expect(manager.preCacheForList([])).resolves.toBeUndefined();

      expect(owners()).toEqual([]);
      expect(mock.rustIndexRegister).not.toHaveBeenCalled();
    });

    it('treats a bad argument as the JavaScript registry does', async () => {
      const bad: Array<[string, (m: CacheManager) => Promise<unknown>]> = [
        ['empty url', (m) => m.removeCachedVideo('')],
        ['number', (m) => m.removeCachedVideo(5 as any)],
        ['undefined', (m) => m.removeCachedVideo(undefined as any)],
        ['preCacheFor()', (m) => (m as any).preCacheFor()],
        ['preCacheFor(number)', (m) => m.preCacheFor(7 as any)],
      ];
      const results = async (rustPlayback: boolean) => {
        resetTestHarness();
        mock.__enableRustIndex();
        await start(new LFUPolicy(5), rustPlayback);
        const answers: Record<string, string> = {};
        for (const [label, call] of bad) {
          answers[label] = await outcome(() => call(manager));
        }
        manager.disableBridgeServer();
        await flush();
        return answers;
      };

      const javascript = await results(false);
      const indexed = await results(true);

      expect(indexed).toEqual(javascript);
    });

    it('keeps a removed video removed when its download is still running', async () => {
      await start();
      origin('video-bytes');

      const download = manager.preCacheFor(MP4);
      await manager.removeCachedVideo(MP4);
      await download;
      await flush();

      expect(BlobUtilMock.__hasFile(fileOf(MP4))).toBe(false);
      expect(owners()).toEqual([]);
      expect(mock.rustIndexRegister).not.toHaveBeenCalled();
    });

    it('rejects with a stable code, and deletes nothing, when the index does not run', async () => {
      await start();
      await cache(MP4);
      mock.__stopRustIndexUnasked();
      (BlobUtilMock.fs.unlink as jest.Mock).mockClear();

      const removed = await outcome(() => manager.removeCachedVideo(MP4));
      const cleared = await outcome(() => manager.clearCache());

      expect(removed).toBe(`rejected ${CACHE_INDEX_UNAVAILABLE}`);
      expect(cleared).toBe(`rejected ${CACHE_INDEX_UNAVAILABLE}`);
      expect(BlobUtilMock.__hasFile(fileOf(MP4))).toBe(true);
      expect(BlobUtilMock.fs.unlink).not.toHaveBeenCalled();
    });

    it('reads a cached file from the disk, with no JavaScript registry', async () => {
      await start();
      await cache(MP4);

      expect(manager.memoryCache).toBeUndefined();
      await expect(manager.getCachedFileAsync(MP4)).resolves.toBe(fileOf(MP4));
      await expect(
        manager.getCachedFileAsync('https://cdn.example.com/none.mp4')
      ).resolves.toBeUndefined();
    });

    it('takes a new limit when the policy is set again, without a new start', async () => {
      await start(new LFUPolicy(5));

      manager.disableMemoryCache();
      manager.enableMemoryCache(new LFUPolicy(7));
      await flush();

      expect(mock.rustIndexStart).toHaveBeenCalledTimes(1);
      expect(mock.rustIndexSetLimit).toHaveBeenCalledWith(7);
      expect(mock.__rustIndex().capacity).toBe(7);
      expect(mock.rustStop).not.toHaveBeenCalled();
    });
  });

  describe('status events (REQ-7)', () => {
    const playlistFile = () => nameOf(PLAYLIST);
    const key = () => CacheKeyPolicy.keyFor(PLAYLIST);

    it('emits MISS and STALE-FALLBACK from the poll', async () => {
      await start();
      const events = recordEvents(CACHE_STATUS_EVENT);
      mock.__setRustReports([
        { kind: 'playlist', file: playlistFile(), status: 'MISS', bytes: 90 },
        { kind: 'playlist', file: playlistFile(), status: 'STALE-FALLBACK' },
      ]);

      await sync();

      expect(events.events).toEqual([
        { key: key(), status: 'MISS' },
        { key: key(), status: 'STALE-FALLBACK' },
      ]);
      // the core lists what it wrote: JavaScript keeps no entry
      expect(manager.memoryCache).toBeUndefined();
    });

    it('ignores a report of an unknown kind or with a missing field', async () => {
      await start();
      const events = recordEvents(CACHE_STATUS_EVENT);
      mock.__setRustReports([
        { kind: 'mystery', file: playlistFile() },
        { kind: 'playlist', status: 'MISS' },
        { kind: 'playlist', file: playlistFile(), status: 'HIT' },
        { kind: 'playlist', file: '../outside.m3u8', status: 'MISS' },
        { kind: 'evicted', files: [playlistFile()], bytes: 1 },
        { kind: 'evicted', owner: playlistFile(), files: ['x/y'], bytes: 1 },
        { kind: 'notice', code: 'index-empty' },
        { kind: 'notice', id: 1 },
      ]);
      const notices = recordEvents('RNCV_CACHE_INDEX_NOTICE');

      await expect(sync()).resolves.toBeUndefined();

      expect(events.events).toEqual([]);
      expect(
        notices.events.filter((n: any) => n.code !== 'index-mode')
      ).toEqual([]);
    });

    it('gives each notice once, even when the start returned it too', async () => {
      mock.__setRustIndexNotices([
        { kind: 'notice', id: 4, code: 'index-damaged', detail: 'kept' },
      ]);
      const notices = recordEvents('RNCV_CACHE_INDEX_NOTICE');
      await start();
      mock.__setRustReports([
        { kind: 'notice', id: 4, code: 'index-damaged', detail: 'kept' },
        { kind: 'notice', id: 5, code: 'index-write-failed', detail: 'full' },
      ]);

      await sync();

      expect(
        notices.events.filter((n: any) => n.code !== 'index-mode')
      ).toEqual([
        { id: 4, code: 'index-damaged', detail: 'kept' },
        { id: 5, code: 'index-write-failed', detail: 'full' },
      ]);
    });

    it('takes an eviction report without a JavaScript entry to change', async () => {
      await start(new LFUPolicy(1));
      await cache(MP4);
      await cache(OTHER_MP4, 'other-bytes');

      await sync();

      // the index kept one video and deleted the oldest
      expect(owners()).toEqual([nameOf(OTHER_MP4)]);
      expect(BlobUtilMock.__hasFile(fileOf(MP4))).toBe(false);
      expect(BlobUtilMock.__hasFile(fileOf(OTHER_MP4))).toBe(true);
    });
  });

  describe('downloads of JavaScript (REQ-8)', () => {
    it('registers a verified MP4 with its size, marked while it downloads', async () => {
      await start();

      await cache(MP4, 'video-bytes');

      expect(mock.rustIndexRegister).toHaveBeenCalledWith(
        nameOf(MP4),
        `11\t\t${nameOf(MP4)}\n`
      );
      const [mark, register, release] = [
        mock.rustIndexMark,
        mock.rustIndexRegister,
        mock.rustIndexRelease,
      ].map((fn) => fn.mock.invocationCallOrder[0]);
      expect(mark).toBeLessThan(register);
      expect(register).toBeLessThan(release);
      expect(mock.rustIndexMark).toHaveBeenCalledWith(nameOf(MP4));
      expect(mock.rustIndexRelease).toHaveBeenCalledWith(nameOf(MP4));
      expect(owners()).toEqual([nameOf(MP4)]);
      expect(mock.__rustIndex().owners[nameOf(MP4)].marks).toBe(0);
    });

    it('registers a prefetched playlist and its segments under the playlist', async () => {
      await start();
      const text = [
        '#EXTM3U',
        '#EXTINF:2.0,',
        'seg0.ts',
        '#EXTINF:2.0,',
        'seg1.ts',
      ];
      BlobUtilMock.__setFetchResponse((request: { url: string }) => {
        if (request.url === PLAYLIST) {
          return { data: Buffer.from(text.join('\n')).toString('base64') };
        }
        const body = request.url.split('/').pop()!;
        return {
          headers: { 'Content-Length': String(body.length) },
          data: body,
        };
      });

      await manager.preCacheFor(PLAYLIST);

      const files = ['seg0.ts', 'seg1.ts'].map((name) =>
        nameOf(`https://cdn.example.com/v/${name}`)
      );
      const listed = mock.__rustIndex().owners[nameOf(PLAYLIST)];
      expect(listed.files).toEqual([nameOf(PLAYLIST), ...files]);
      expect(listed.marks).toBe(0);
      expect(owners()).toEqual([nameOf(PLAYLIST)]);
      expect(mock.__contractViolations).toEqual([]);
    });

    it('registers nothing when the download fails verification, and deletes its part', async () => {
      await start();

      origin('video-bytes', 99);
      await manager.preCacheFor(MP4);
      BlobUtilMock.__setFetchError(new Error('offline'));
      await manager.preCacheFor(OTHER_MP4);

      expect(mock.rustIndexRegister).not.toHaveBeenCalled();
      expect(owners()).toEqual([]);
      [MP4, OTHER_MP4].forEach((url) => {
        expect(BlobUtilMock.__hasFile(fileOf(url))).toBe(false);
        expect(BlobUtilMock.__hasFile(`${fileOf(url)}.part`)).toBe(false);
      });
      // every mark was ended
      expect(mock.rustIndexRelease).toHaveBeenCalledTimes(
        mock.rustIndexMark.mock.calls.length
      );
    });

    it('does not list an MP4 twice, and the index limit evicts it with the rest', async () => {
      await start(new LFUPolicy(1));

      await cache(MP4);
      await cache(MP4);
      expect(owners()).toEqual([nameOf(MP4)]);

      await cache(OTHER_MP4, 'other-bytes');
      expect(owners()).toEqual([nameOf(OTHER_MP4)]);
      expect(BlobUtilMock.__hasFile(fileOf(MP4))).toBe(false);
    });

    it('keeps the JavaScript registry out of it', async () => {
      await start(new FreePolicy());
      await cache(MP4);

      expect(manager.memoryCache).toBeUndefined();
      expect(manager.contain(MP4)).toBe(false);
      expect(BlobUtilMock.fs.writeFile).not.toHaveBeenCalledWith(
        manager.localFileUrl,
        expect.anything(),
        expect.anything()
      );
    });
  });
});
