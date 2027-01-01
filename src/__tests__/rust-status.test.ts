/**
 * With the Rust core serving: cache status events and the server state.
 */
import {
  CacheManager,
  CACHE_STATUS_EVENT,
  getServerState,
  __resetServerStateForTests,
} from '../ProxyCacheManager';
import { KEY_PREFIX } from '../Utils/constants';
import NativeProxyMock from '../__mock__/native-cache-video-http-proxy';
import { recordEvents, resetTestHarness } from '../__mock__/harness';

const PORT = 50432;
const VIDEO = 'https://cdn.example.com/v/index.m3u8';

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('status with the Rust core serving', () => {
  let manager: CacheManager;

  const key = 'aa11';
  const name = `${KEY_PREFIX}-${key}.m3u8`;
  const sync = () => (manager as any).syncRustCore() as Promise<void>;
  const report = (status: string) => ({
    kind: 'playlist',
    file: name,
    status,
    bytes: 50,
  });

  async function start() {
    await manager.enableBridgeServer(PORT);
  }

  beforeEach(() => {
    resetTestHarness();
    __resetServerStateForTests();
    NativeProxyMock.__enableRustIndex();
    manager = new CacheManager();
  });

  afterEach(async () => {
    manager.disableBridgeServer();
    await flush();
  });

  it('emits MISS for a fresh playlist and STALE-FALLBACK for the stored one', async () => {
    await start();
    const events = recordEvents(CACHE_STATUS_EVENT);
    NativeProxyMock.__setRustReports([
      report('MISS'),
      report('STALE-FALLBACK'),
      // the origin failed and nothing was stored
      { kind: 'playlist', file: name, status: 'MISS' },
    ]);

    await sync();

    expect(events.events).toEqual([
      { key, status: 'MISS' },
      { key, status: 'STALE-FALLBACK' },
      { key, status: 'MISS' },
    ]);
  });

  it('says nothing of a playlist a poll sent before a clear brings back', async () => {
    await start();
    const events = recordEvents(CACHE_STATUS_EVENT);
    NativeProxyMock.__setRustReports([report('MISS')]);

    const late = sync();
    await manager.clearCache();
    await late;

    expect(events.events).toEqual([]);
  });

  it('leaves ready when the core stops unasked', async () => {
    await start();
    await sync();
    expect(getServerState()).toEqual({ status: 'ready', port: PORT });

    NativeProxyMock.__stopRustCoreUnasked();
    await sync();

    expect(manager.serverState).toEqual({ status: 'failed', port: null });
    expect(getServerState()).toEqual({ status: 'failed', port: null });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(manager.reverseProxyURL(VIDEO)).toBe(VIDEO);
    warn.mockRestore();
  });

  it('keeps its state when a late answer belongs to an earlier start', async () => {
    await start();
    const late = sync();
    manager.disableBridgeServer('backgrounded');
    await late;

    expect(manager.serverState).toEqual({ status: 'idle', port: null });
  });
});
