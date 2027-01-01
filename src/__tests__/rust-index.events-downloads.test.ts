/** rust-index — the core index owns the folder: status events (REQ-7). */
import {
  CacheManager,
  CACHE_STATUS_EVENT,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

const PORT = 50444;

const mock = NativeProxyMock as any;
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('the core index owns the folder', () => {
  let manager: CacheManager;

  const key = 'bb22';
  const playlistFile = `${KEY_PREFIX}-${key}.m3u8`;
  const sync = () => (manager as any).syncRustCore() as Promise<void>;

  async function start() {
    manager = new CacheManager();
    await manager.enableBridgeServer(PORT);
  }

  beforeEach(() => {
    resetTestHarness();
    mock.__enableRustIndex();
    __resetServerStateForTests();
  });

  afterEach(async () => {
    manager.disableBridgeServer();
    await flush();
  });

  describe('status events (REQ-7)', () => {
    it('emits MISS and STALE-FALLBACK from the poll', async () => {
      await start();
      const events = recordEvents(CACHE_STATUS_EVENT);
      mock.__setRustReports([
        { kind: 'playlist', file: playlistFile, status: 'MISS', bytes: 90 },
        { kind: 'playlist', file: playlistFile, status: 'STALE-FALLBACK' },
      ]);

      await sync();

      expect(events.events).toEqual([
        { key, status: 'MISS' },
        { key, status: 'STALE-FALLBACK' },
      ]);
    });

    it('ignores a report of an unknown kind or with a missing field', async () => {
      await start();
      const events = recordEvents(CACHE_STATUS_EVENT);
      mock.__setRustReports([
        null,
        7,
        { kind: 'mystery', file: playlistFile },
        { kind: 'playlist', status: 'MISS' },
        { kind: 'playlist', file: playlistFile, status: 'HIT' },
        { kind: 'playlist', file: '../outside.m3u8', status: 'MISS' },
        { kind: 'evicted', files: [playlistFile], bytes: 1 },
        { kind: 'evicted', owner: playlistFile, files: ['x/y'], bytes: 1 },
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

    it('takes an answer it cannot read as nothing', async () => {
      await start();
      for (const answer of ['not json', '[]', '{"port":"x"}', undefined]) {
        mock.rustPoll.mockReturnValueOnce(Promise.resolve(answer));
        await expect(sync()).resolves.toBeUndefined();
      }
      mock.rustPoll.mockReturnValueOnce(Promise.reject(new Error('no core')));
      await expect(sync()).resolves.toBeUndefined();
      expect(manager.serverState.status).toBe('ready');
    });

    it('asks the core by itself while it serves, and not after', async () => {
      jest.useFakeTimers();
      try {
        await start();
        await jest.advanceTimersByTimeAsync(1100);
        expect(mock.rustPoll.mock.calls.length).toBeGreaterThanOrEqual(2);

        manager.disableBridgeServer('backgrounded');
        await jest.advanceTimersByTimeAsync(0);
        mock.rustPoll.mockClear();
        await jest.advanceTimersByTimeAsync(2000);
        expect(mock.rustPoll).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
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
  });
});
